export function scrollDeltaToKeepVisible(rowTop, rowBottom, viewTop, viewBottom) {
  const rowHeight = rowBottom - rowTop;
  const viewHeight = viewBottom - viewTop;
  if (!(viewHeight > 0)) return 0;
  if (rowHeight > viewHeight || rowTop < viewTop) return rowTop - viewTop;
  if (rowBottom > viewBottom) return rowBottom - viewBottom;
  return 0;
}

export function listScroller(row) {
  let node = row?.parentElement;
  while (node && node !== document.body) {
    const overflowY = getComputedStyle(node).overflowY;
    if (overflowY === 'auto' || overflowY === 'scroll') return node;
    node = node.parentElement;
  }
  return null;
}

export function keepRowInView(row) {
  if (!row || row.getClientRects().length === 0) return;
  const scroller = listScroller(row);
  if (!scroller) return;
  const view = scroller.getBoundingClientRect();
  let viewTop = view.top;
  if (scroller.classList.contains('events-panel')) {
    const header = scroller.querySelector(':scope > .drawer-header');
    if (header) viewTop = Math.max(viewTop, header.getBoundingClientRect().bottom);
  }
  const box = row.getBoundingClientRect();
  const delta = scrollDeltaToKeepVisible(box.top, box.bottom, viewTop, view.bottom);
  if (delta) scroller.scrollTop += delta;
}
