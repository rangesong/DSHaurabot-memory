// Delivery evidence helpers. This module never sends, reads a store, or changes configuration.
export function ownerReceiptId(id) {
  if ((typeof id !== 'string' && typeof id !== 'number') || (typeof id === 'number' && !Number.isFinite(id))) return null;
  const value = String(id).trim();
  return value && !value.startsWith('sim-') ? value : null;
}
export function ownerReceiptContent(message, {spoken = '', spokenFile = ''} = {}) {
  const segments = Array.isArray(message) ? message : [];
  const speech = typeof spoken === 'string' && spokenFile && segments.some(segment => segment?.type === 'record' && segment.data?.file === spokenFile) ? spoken.trim() : '';
  const text = segments.filter(segment => segment?.type === 'text').map(segment => String(segment.data?.text || '')).join('').trim();
  const media = [];
  for (const segment of segments) {
    const label = segment?.type === 'image' ? '[图片]' : segment?.type === 'record' ? '[语音]' : segment?.type === 'file' ? '[文件]' : segment?.type === 'video' ? '[视频]' : ['face','mface'].includes(segment?.type) ? '[表情]' : ['share','music','location','contact','dice','rps','json','xml'].includes(segment?.type) ? '[卡片]' : '';
    if (label && !media.includes(label)) media.push(label);
  }
  const deliveredText = [speech, text].filter(Boolean).join('\n');
  return {text: deliveredText, line: [deliveredText, ...media].filter(Boolean).join(' ')};
}

export function summarizeOwnerReceipts(receipts, {queued = [], unknown = 0, failed = 0, blocked = false} = {}) {
  const seen = new Set(), confirmed = [];
  for (const receipt of Array.isArray(receipts) ? receipts : []) {
    const id = ownerReceiptId(receipt?.messageId);
    if (id === null) continue;
    if (!seen.has(id)) { seen.add(id); confirmed.push(receipt); }
  }
  const incomplete = queued.length > 0 || unknown > 0 || failed > 0 || blocked;
  const deliveryStatus = confirmed.length ? incomplete ? 'partial' : 'sent' : unknown > 0 ? 'unknown' : queued.length ? 'pending' : blocked ? 'blocked' : 'failed';
  return {deliveryStatus, confirmed: confirmed.length, queued: queued.length, queued_ids: [...queued], unknown,
    sent: confirmed.map(receipt => receipt.text).filter(Boolean).join('\n'),
    line: confirmed.map(receipt => receipt.line).filter(Boolean).join('\n'),
    message_ids: confirmed.map(receipt => String(receipt.messageId))};
}
