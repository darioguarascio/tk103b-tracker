function mapTiles(key = process.env.CARTO_API_KEY) {
  const carto = String(key || '').trim();
  if (!carto) {
    return {
      url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
      maxZoom: 13,
      attribution: '&copy; OpenStreetMap',
    };
  }
  return {
    url: `https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png?key=${encodeURIComponent(carto)}`,
    subdomains: 'abcd',
    maxZoom: 20,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>, &copy; <a href="https://carto.com/attributions">CARTO</a>',
  };
}

module.exports = { mapTiles };
