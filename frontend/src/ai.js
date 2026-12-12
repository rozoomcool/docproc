import nacl from 'tweetnacl';

export const deepseek = ['DeepSeek', 'https://api.deepseek.com/v1', 'deepseek-flash'];

// Recognise saved settings and pasted Chat Completions URLs, never lookalike domains.
export function normalizeAI(cfg) {
  const url = cfg.url.trim();
  if (
    cfg.provider === 'personal' &&
    /^(?:https?:\/\/)?api\.deepseek\.com(?::443)?(?:\/v1)?(?:\/chat\/completions)?\/?$/i.test(url)
  ) {
    return { ...cfg, url: deepseek[1], model: cfg.model.trim() || deepseek[2] };
  }
  return { ...cfg, url, model: cfg.model.trim() };
}

const encode = (bytes) => btoa(String.fromCharCode(...bytes));

// On an HTTP LAN page Web Crypto's subtle API is unavailable. Use a fresh
// authenticated box per request. Never fall back to sending the raw key.
export function protectKey(cfg, action, recipient) {
  const { key, ...settings } = cfg;
  const sender = nacl.box.keyPair();
  const nonce = nacl.randomBytes(nacl.box.nonceLength);
  const payload = new TextEncoder().encode(JSON.stringify([action, cfg.url, key.trim()]));
  try {
    const publicKey = Uint8Array.from(atob(recipient), (ch) => ch.charCodeAt(0));
    const ciphertext = nacl.box(payload, nonce, publicKey, sender.secretKey);
    return {
      ...settings,
      key_box: {
        recipient,
        sender: encode(sender.publicKey),
        nonce: encode(nonce),
        ciphertext: encode(ciphertext),
      },
    };
  } finally {
    sender.secretKey.fill(0);
    payload.fill(0);
  }
}
