#!/usr/bin/env python3
"""Poll NIU cloud positions for the scooters on this account.

Reads account.json from NIU_DATA (default /data). Writes niu.cache.json and
niu.history.json into NIU_DATA/published. The password never leaves that host
directory and is not printed.
"""

import hashlib
import json
import os
import time
import urllib.error
import urllib.parse
import urllib.request

DATA = os.environ.get("NIU_DATA", "/data")
ACCOUNT_URL = "https://account-fk.niu.com/v3/api/oauth2/token"
API = "https://app-api-fk.niu.com"
APP_ID = "niu_8xt1afu6"
UA = (
    "manager/4.10.1 (android; IN2020 11);lang=en-US;clientIdentifier=Overseas;"
    "timezone=Europe/Rome;model=IN2020;deviceName=IN2020;ostype=android"
)
STILL_S = 60
RUN_S = 15
EXTRA_S = 300


def read_json(path):
    try:
        with open(path) as handle:
            return json.load(handle)
    except FileNotFoundError:
        return None


def write_json(path, payload):
    os.makedirs(os.path.dirname(path), mode=0o755, exist_ok=True)
    tmp = path + ".tmp"
    with open(tmp, "w") as handle:
        json.dump(payload, handle, ensure_ascii=False)
        handle.write("\n")
    os.chmod(tmp, 0o644)
    os.replace(tmp, path)


def request(method, url, token=None, body=None, form=None):
    data = None
    headers = {"Accept": "application/json", "User-Agent": UA}
    if token:
        headers["token"] = token
    if form is not None:
        data = urllib.parse.urlencode(form).encode()
        headers["Content-Type"] = "application/x-www-form-urlencoded"
    elif body is not None:
        data = json.dumps(body).encode()
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            return resp.status, json.loads(resp.read().decode())
    except urllib.error.HTTPError as err:
        raw = err.read().decode(errors="replace")
        try:
            return err.code, json.loads(raw)
        except json.JSONDecodeError:
            return err.code, {"desc": raw[:180]}


def login(account):
    password = account.get("password") or ""
    code, payload = request("POST", ACCOUNT_URL, form={
        "account": account.get("account") or account.get("phone"),
        "app_id": APP_ID,
        "grant_type": "password",
        "password": hashlib.md5(password.encode()).hexdigest(),
        "scope": "base",
    })
    token = ((payload.get("data") or {}).get("token") or {}) if isinstance(payload.get("data"), dict) else {}
    access = token.get("access_token")
    print("login", code, payload.get("status"), payload.get("desc"), "ok" if access else "failed", flush=True)
    if not access:
        return None
    saved = {
        "access_token": access,
        "refresh_token": token.get("refresh_token"),
        "token_expires_in": token.get("token_expires_in"),
        "refresh_token_expires_in": token.get("refresh_token_expires_in"),
    }
    path = os.path.join(DATA, "token.json")
    write_json(path, saved)
    os.chmod(path, 0o600)
    return access


def token():
    account = read_json(os.path.join(DATA, "account.json")) or {}
    saved = read_json(os.path.join(DATA, "token.json")) or {}
    expires = saved.get("token_expires_in")
    fresh = isinstance(expires, (int, float)) and time.time() < float(expires) - 86400
    access = saved.get("access_token") if fresh else None
    if access:
        return access
    return login(account)


def scooter_fix(item, info):
    data = info.get("data") if isinstance(info.get("data"), dict) else {}
    pos = data.get("postion") if isinstance(data.get("postion"), dict) else {}
    batteries = data.get("batteries") if isinstance(data.get("batteries"), dict) else {}
    compartment = batteries.get("compartmentA") if isinstance(batteries.get("compartmentA"), dict) else {}
    gps = data.get("gpsTimestamp")
    gps_time = None
    if isinstance(gps, (int, float)) and gps > 0:
        gps_time = time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(gps / 1000)) + f".{int(gps) % 1000:03d}Z"
    battery = compartment.get("batteryCharging")
    return {
        "sn": item.get("sn_id") or item.get("sn"),
        "name": (item.get("scooter_name") or item.get("name") or "").strip(),
        "model": (item.get("sku_name") or "NIU").strip(),
        "lat": pos.get("lat"),
        "lng": pos.get("lng"),
        "gpsTime": gps_time,
        "battery": battery if isinstance(battery, (int, float)) else None,
        "estimatedMileage": data.get("estimatedMileage"),
        "speed": data.get("nowSpeed") or 0,
        "accOn": bool(data.get("isAccOn")),
        "connected": data.get("isConnected"),
        "charging": bool(data.get("isCharging")),
        "locked": data.get("lockStatus") == 1,
    }


def remember(history, fix):
    sn = fix.get("sn")
    if not sn or not fix.get("gpsTime"):
        return
    bucket = history.setdefault(sn, {"entries": []})
    entries = bucket["entries"]
    for entry in entries:
        if entry.get("gpsTime") == fix["gpsTime"]:
            entry["battery"] = fix.get("battery")
            entry["speed"] = fix.get("speed") or 0
            return
    entries.append({
        "gpsTime": fix["gpsTime"],
        "lat": fix.get("lat"),
        "lng": fix.get("lng"),
        "battery": fix.get("battery"),
        "speed": fix.get("speed") or 0,
    })
    if len(entries) > 20000:
        del entries[:-20000]


def as_num(value):
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    if number != number or number in (float("inf"), float("-inf")):
        return None
    return number


def iso_ms(ms):
    if not isinstance(ms, (int, float)) or ms <= 0:
        return None
    whole = int(ms)
    return time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(whole / 1000)) + f".{whole % 1000:03d}Z"


def ride_from(item):
    start = item.get("startPoint") if isinstance(item.get("startPoint"), dict) else {}
    end = item.get("lastPoint") if isinstance(item.get("lastPoint"), dict) else {}
    started = iso_ms(item.get("startTime"))
    ended = iso_ms(item.get("endTime"))
    if not started or not ended:
        return None
    return {
        "id": item.get("trackId"),
        "start": started,
        "end": ended,
        "startLat": as_num(start.get("lat")),
        "startLng": as_num(start.get("lng")),
        "endLat": as_num(end.get("lat")),
        "endLng": as_num(end.get("lng")),
        "distanceM": as_num(item.get("distance")),
        "durationS": as_num(item.get("ridingtime")),
        "avgKmh": as_num(item.get("avespeed")),
    }


def recent_rides(access, sn):
    rides = []
    seen = set()
    cutoff = time.time() - 14 * 86400
    for index in range(0, 40, 10):
        code, payload = request("POST", API + "/v5/track/list/v2", token=access, body={
            "index": str(index),
            "pagesize": 10,
            "sn": sn,
        })
        items = ((payload.get("data") or {}).get("items") or []) if isinstance(payload.get("data"), dict) else []
        if code != 200 or payload.get("status") not in (0, None) or not items:
            break
        oldest = None
        for item in items:
            ride = ride_from(item)
            if not ride or ride["id"] in seen:
                continue
            seen.add(ride["id"])
            rides.append(ride)
            stamp = item.get("startTime")
            if isinstance(stamp, (int, float)):
                oldest = stamp if oldest is None else min(oldest, stamp)
        if len(items) < 10 or oldest is None or oldest / 1000 < cutoff:
            break
    rides.sort(key=lambda ride: ride["start"], reverse=True)
    return rides[:40]


def enrich(access, sn, fix):
    _, tally = request("POST", API + "/motoinfo/overallTally", token=access, body={"sn": sn})
    totals = tally.get("data") if isinstance(tally.get("data"), dict) else {}
    if tally.get("status") == 0:
        fix["odometerKm"] = as_num(totals.get("totalMileage"))
        days = totals.get("bindDaysCount")
        fix["bindDays"] = int(days) if isinstance(days, (int, float)) else None
    _, battery = request(
        "GET",
        API + "/v3/motor_data/battery_info?sn=" + urllib.parse.quote(sn),
        token=access,
    )
    info = battery.get("data") if isinstance(battery.get("data"), dict) else {}
    batteries = info.get("batteries") if isinstance(info.get("batteries"), dict) else {}
    compartment = batteries.get("compartmentA") if isinstance(batteries.get("compartmentA"), dict) else {}
    if battery.get("status") == 0:
        fix["batteryHealth"] = as_num(compartment.get("gradeBattery"))
        fix["temperature"] = as_num(compartment.get("temperature"))
    rides = recent_rides(access, sn)
    fix["rides"] = rides
    fix["lastRide"] = rides[0] if rides else None
    print(
        "extra",
        fix.get("name") or sn,
        "odo",
        fix.get("odometerKm"),
        "health",
        fix.get("batteryHealth"),
        "temp",
        fix.get("temperature"),
        "rides",
        len(rides),
        flush=True,
    )


def running(fix):
    return bool(fix.get("accOn")) or (fix.get("speed") or 0) >= 1


def shifted(prev, fix):
    if not prev or prev.get("lat") is None or fix.get("lat") is None:
        return False
    try:
        from math import asin, cos, radians, sin, sqrt
        lat1, lon1 = radians(float(prev["lat"])), radians(float(prev["lng"]))
        lat2, lon2 = radians(float(fix["lat"])), radians(float(fix["lng"]))
        dlat, dlon = lat2 - lat1, lon2 - lon1
        h = sin(dlat / 2) ** 2 + cos(lat1) * cos(lat2) * sin(dlon / 2) ** 2
        km = 2 * 6371 * asin(min(1, sqrt(h)))
    except (TypeError, ValueError):
        return False
    return km >= 0.03


def poll_once(access):
    code, listing = request("GET", API + "/v5/scooter/list", token=access)
    items = ((listing.get("data") or {}).get("items") or []) if isinstance(listing.get("data"), dict) else []
    print("list", code, listing.get("status"), listing.get("desc"), "count", len(items), flush=True)
    if listing.get("status") not in (0, None) or not items:
        return None
    scooters = []
    previous = {
        item.get("sn"): item
        for item in (read_json(os.path.join(DATA, "published", "niu.cache.json")) or {}).get("scooters") or []
    }
    history_path = os.path.join(DATA, "published", "niu.history.json")
    history_doc = read_json(history_path) or {"scooters": {}}
    history = history_doc.setdefault("scooters", {})
    for item in items:
        sn = item.get("sn_id") or item.get("sn")
        if not sn:
            continue
        info_code, info = request(
            "GET",
            API + "/v3/motor_data/index_info?sn=" + urllib.parse.quote(sn),
            token=access,
        )
        fix = scooter_fix(item, info)
        print(
            "fix",
            fix.get("name") or sn,
            info_code,
            info.get("status"),
            info.get("desc"),
            "battery",
            fix.get("battery"),
            "gps",
            fix.get("gpsTime"),
            flush=True,
        )
        if info.get("status") != 0:
            continue
        now = time.time()
        was_on = running(previous.get(sn) or {})
        is_on = running(fix)
        extra_due = sn not in extra_at or now - extra_at[sn] >= EXTRA_S or (was_on and not is_on)
        if extra_due:
            enrich(access, sn, fix)
            extra_at[sn] = now
        else:
            prev = previous.get(sn) or {}
            for key in ("odometerKm", "bindDays", "batteryHealth", "temperature", "rides", "lastRide"):
                if key in prev:
                    fix[key] = prev[key]
        remember(history, fix)
        scooters.append(fix)
    published = os.path.join(DATA, "published")
    write_json(os.path.join(published, "niu.cache.json"), {"scooters": scooters})
    write_json(history_path, {"scooters": history})
    return scooters, previous


extra_at = {}


def wait_for(scooters, previous):
    for scooter in scooters or []:
        if running(scooter) or shifted(previous.get(scooter.get("sn")), scooter):
            return RUN_S
    return STILL_S


def main():
    while True:
        delay = STILL_S
        try:
            access = token()
            result = poll_once(access) if access else None
            if result is None and access:
                login(read_json(os.path.join(DATA, "account.json")) or {})
            elif result is not None:
                scooters, previous = result
                delay = wait_for(scooters, previous)
        except Exception as err:
            print("poll_error", type(err).__name__, flush=True)
        print("next", delay, flush=True)
        time.sleep(delay)


if __name__ == "__main__":
    main()
