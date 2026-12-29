// Whether to offer the GPU switch (ipc/gpu.js carries the answer, the card is
// components/MainWindow/GpuOffer.jsx): the built-in model is running on the
// CPU, a discrete card that can hold it is there, and the switch was never
// touched. Integrated graphics are left out: often no faster than the CPU.

// The models are about 2 GB; a "4 GB" card reports a little less than 4.
const MIN_VRAM = 3.5 * 1024 ** 3;

// "NVIDIA GeForce RTX 4090 Laptop GPU" -> "RTX 4090"
function shortCardName(name) {
  return String(name || '')
    .replace(/\((?:TM|R)\)/gi, '')
    .replace(/\b(?:NVIDIA|GeForce|AMD|Radeon|Intel|Laptop GPU|Graphics)\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// `llm` is llm-manager's status(). Returns { card } or null.
function gpuOffer({ decided, llm }) {
  if (decided || llm?.resident?.provider !== 'cpu') return null;
  const card = (llm.runtime?.devices || [])
    .filter((d) => d.typeName === 'gpu' && (d.memory?.total || 0) >= MIN_VRAM)
    .sort((a, b) => b.memory.total - a.memory.total)[0];
  return card ? { card: shortCardName(card.description) || card.name } : null;
}

module.exports = { gpuOffer, shortCardName };
