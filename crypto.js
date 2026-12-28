/* ==========================================================================
   Japan 2027 — crypto.js
   Dual-passcode key wrapping (PBKDF2 SHA-256, 200,000 iterations,
   random 16-byte salt + 12-byte IV, AES-256-GCM).
   Zero hardcoded passcodes and zero plaintext trip data.
   ========================================================================== */

(function (global) {
  'use strict';

  const FORMAT = 'jhb2027-vault';
  const VERSION = 2;
  const KDF_NAME = 'PBKDF2';
  const HASH_NAME = 'SHA-256';
  const CIPHER_NAME = 'AES-GCM';
  const CIPHER_LABEL = 'AES-256-GCM';
  const DEFAULT_ITERATIONS = 200000;
  const MIN_ITERATIONS = 10000;
  const MAX_ITERATIONS = 5000000;
  const SALT_BYTES = 16;
  const IV_BYTES = 12;
  const KEY_BYTES = 32;
  const DEFAULT_VAULT_URL = './data.enc.json';

  const encoder = new TextEncoder();
  const decoder = new TextDecoder();

  function assertWebCrypto() {
    if (
      typeof global.crypto === 'undefined' ||
      !global.crypto.subtle ||
      typeof global.crypto.getRandomValues !== 'function'
    ) {
      throw new Error(
        'Web Crypto API is unavailable. Open this app over HTTPS or http://localhost.'
      );
    }
    return global.crypto;
  }

  function randomBytes(length) {
    const cryptoApi = assertWebCrypto();
    const out = new Uint8Array(length);
    cryptoApi.getRandomValues(out);
    return out;
  }

  function bytesToBase64(bytes) {
    const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const chunkSize = 0x4000;
    let binary = '';
    for (let i = 0; i < arr.length; i += chunkSize) {
      const slice = arr.subarray(i, Math.min(i + chunkSize, arr.length));
      binary += String.fromCharCode.apply(null, slice);
    }
    return btoa(binary);
  }

  function base64ToBytes(b64) {
    if (typeof b64 !== 'string' || !b64.length) {
      throw new Error('Invalid base64 payload.');
    }
    const binary = atob(b64);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  }

  function validateEnvelope(envelope) {
    if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) {
      throw new Error('Vault file is not a valid JSON object.');
    }
    if (envelope.format !== FORMAT) {
      throw new Error('Unsupported vault format.');
    }
    if (
      !Number.isInteger(envelope.iterations) ||
      envelope.iterations < MIN_ITERATIONS ||
      envelope.iterations > MAX_ITERATIONS
    ) {
      throw new Error('Invalid key derivation iteration count.');
    }
    if (envelope.kdf && envelope.kdf !== KDF_NAME) {
      throw new Error('Unsupported key derivation function.');
    }
    if (envelope.hash && envelope.hash !== HASH_NAME) {
      throw new Error('Unsupported hash algorithm.');
    }
    if (typeof envelope.dataIv !== 'string' || typeof envelope.ciphertext !== 'string') {
      throw new Error('Vault payload is missing IV or ciphertext.');
    }
    if (!Array.isArray(envelope.slots) || envelope.slots.length < 1) {
      throw new Error('Vault does not contain any passcode key slots.');
    }
    for (let i = 0; i < envelope.slots.length; i += 1) {
      const slot = envelope.slots[i];
      if (
        !slot ||
        typeof slot.salt !== 'string' ||
        typeof slot.iv !== 'string' ||
        typeof slot.wrappedKey !== 'string'
      ) {
        throw new Error('Vault key slot #' + (i + 1) + ' is malformed.');
      }
    }
    return true;
  }

  async function deriveKek(passcode, saltBytes, iterations, hashName, usages) {
    const cryptoApi = assertWebCrypto();
    const keyMaterial = await cryptoApi.subtle.importKey(
      'raw',
      encoder.encode(passcode),
      { name: KDF_NAME },
      false,
      ['deriveKey']
    );

    return cryptoApi.subtle.deriveKey(
      {
        name: KDF_NAME,
        salt: saltBytes,
        iterations: iterations,
        hash: hashName || HASH_NAME
      },
      keyMaterial,
      { name: CIPHER_NAME, length: 256 },
      false,
      usages
    );
  }

  function normalizePasscodes(passcodes) {
    if (!Array.isArray(passcodes)) {
      throw new Error('Passcodes must be provided as an array.');
    }
    const clean = [];
    for (let i = 0; i < passcodes.length; i += 1) {
      const pw = typeof passcodes[i] === 'string' ? passcodes[i] : '';
      if (!pw || !pw.trim()) continue;
      if (clean.indexOf(pw) !== -1) {
        throw new Error('Each passcode slot must use a different passcode.');
      }
      clean.push(pw);
    }
    if (clean.length === 0) {
      throw new Error('Enter at least one non-empty passcode.');
    }
    return clean;
  }

  async function encryptEnvelope(data, passcodes, options) {
    const cryptoApi = assertWebCrypto();
    const opts = options || {};
    const iterations = Number.isInteger(opts.iterations)
      ? opts.iterations
      : DEFAULT_ITERATIONS;

    if (iterations < MIN_ITERATIONS || iterations > MAX_ITERATIONS) {
      throw new Error('Iterations must be between ' + MIN_ITERATIONS + ' and ' + MAX_ITERATIONS + '.');
    }

    const activePasscodes = normalizePasscodes(passcodes);
    const labels = Array.isArray(opts.labels) ? opts.labels : [];
    const plaintext = typeof data === 'string' ? data : JSON.stringify(data);

    /* Confirm input is valid JSON before encrypting */
    JSON.parse(plaintext);

    const rawCek = randomBytes(KEY_BYTES);
    const cekKey = await cryptoApi.subtle.importKey(
      'raw',
      rawCek,
      { name: CIPHER_NAME },
      false,
      ['encrypt']
    );

    const dataIv = randomBytes(IV_BYTES);
    const cipherBuf = await cryptoApi.subtle.encrypt(
      { name: CIPHER_NAME, iv: dataIv },
      cekKey,
      encoder.encode(plaintext)
    );

    const slots = [];
    for (let i = 0; i < activePasscodes.length; i += 1) {
      const slotSalt = randomBytes(SALT_BYTES);
      const slotIv = randomBytes(IV_BYTES);
      const kek = await deriveKek(
        activePasscodes[i],
        slotSalt,
        iterations,
        HASH_NAME,
        ['encrypt']
      );
      const wrappedBuf = await cryptoApi.subtle.encrypt(
        { name: CIPHER_NAME, iv: slotIv },
        kek,
        rawCek
      );

      slots.push({
        label: labels[i] ? String(labels[i]) : 'Passcode ' + (i + 1),
        salt: bytesToBase64(slotSalt),
        iv: bytesToBase64(slotIv),
        wrappedKey: bytesToBase64(new Uint8Array(wrappedBuf))
      });
    }

    /* Best-effort wipe of raw CEK bytes from memory */
    rawCek.fill(0);

    return {
      format: FORMAT,
      version: VERSION,
      kdf: KDF_NAME,
      hash: HASH_NAME,
      iterations: iterations,
      cipher: CIPHER_LABEL,
      dataIv: bytesToBase64(dataIv),
      ciphertext: bytesToBase64(new Uint8Array(cipherBuf)),
      slots: slots,
      createdAt: new Date().toISOString()
    };
  }

  async function unwrapAndDecrypt(envelope, passcode) {
    const cryptoApi = assertWebCrypto();
    validateEnvelope(envelope);

    if (typeof passcode !== 'string' || !passcode.length) {
      throw new Error('Enter a passcode to unlock.');
    }

    const hashName = envelope.hash || HASH_NAME;
    let rawCekBuf = null;
    let matchedIndex = -1;
    let matchedLabel = '';

    for (let i = 0; i < envelope.slots.length; i += 1) {
      const slot = envelope.slots[i];
      const slotSalt = base64ToBytes(slot.salt);
      const slotIv = base64ToBytes(slot.iv);
      const wrappedKey = base64ToBytes(slot.wrappedKey);
      const kek = await deriveKek(
        passcode,
        slotSalt,
        envelope.iterations,
        hashName,
        ['decrypt']
      );

      try {
        rawCekBuf = await cryptoApi.subtle.decrypt(
          { name: CIPHER_NAME, iv: slotIv },
          kek,
          wrappedKey
        );
        matchedIndex = i;
        matchedLabel = slot.label || 'Passcode ' + (i + 1);
        break;
      } catch (_) {
        /* Try next passcode slot */
      }
    }

    if (!rawCekBuf || matchedIndex === -1) {
      throw new Error('Incorrect passcode. Please try again.');
    }

    const rawCek = new Uint8Array(rawCekBuf);
    let plaintext = '';
    try {
      const cekKey = await cryptoApi.subtle.importKey(
        'raw',
        rawCek,
        { name: CIPHER_NAME },
        false,
        ['decrypt']
      );
      const dataIv = base64ToBytes(envelope.dataIv);
      const ciphertext = base64ToBytes(envelope.ciphertext);
      const plainBuf = await cryptoApi.subtle.decrypt(
        { name: CIPHER_NAME, iv: dataIv },
        cekKey,
        ciphertext
      );
      plaintext = decoder.decode(plainBuf);
    } catch (_) {
      throw new Error('Vault data failed integrity verification (corrupted or modified file).');
    } finally {
      rawCek.fill(0);
    }

    return {
      plaintext: plaintext,
      slotIndex: matchedIndex,
      slotLabel: matchedLabel
    };
  }

  async function decryptEnvelope(envelope, passcode) {
    const result = await unwrapAndDecrypt(envelope, passcode);
    let parsed;
    try {
      parsed = JSON.parse(result.plaintext);
    } catch (_) {
      throw new Error('Decrypted payload is not valid JSON.');
    }
    return {
      data: parsed,
      slotIndex: result.slotIndex,
      slotLabel: result.slotLabel
    };
  }

  async function verifyEnvelope(envelope, passcodes, expectedPlaintext) {
    const activePasscodes = normalizePasscodes(passcodes);
    const verifiedSlots = [];
    for (let i = 0; i < activePasscodes.length; i += 1) {
      const res = await unwrapAndDecrypt(envelope, activePasscodes[i]);
      if (typeof expectedPlaintext === 'string' && res.plaintext !== expectedPlaintext) {
        throw new Error('Self-check mismatch on slot #' + (res.slotIndex + 1) + '.');
      }
      JSON.parse(res.plaintext);
      verifiedSlots.push({
        slotIndex: res.slotIndex,
        slotLabel: res.slotLabel,
        ok: true
      });
    }
    return verifiedSlots;
  }

  const ENVELOPE_CACHE_KEY = 'jhb2027_vault_envelope_v2';

  async function loadEnvelope(url) {
    const target = url || DEFAULT_VAULT_URL;
    let response = null;
    try {
      response = await fetch(target);
    } catch (_) {
      response = null;
    }

    if (response && response.ok) {
      let envelope;
      try {
        envelope = await response.json();
      } catch (_) {
        throw new Error('Encrypted vault file (' + target + ') is not valid JSON.');
      }
      validateEnvelope(envelope);
      try {
        localStorage.setItem(ENVELOPE_CACHE_KEY, JSON.stringify(envelope));
      } catch (_) {
        /* ignore quota errors */
      }
      return envelope;
    }

    /* Offline fallback: load last verified encrypted envelope from localStorage */
    try {
      const cachedRaw = localStorage.getItem(ENVELOPE_CACHE_KEY);
      if (cachedRaw) {
        const cachedEnv = JSON.parse(cachedRaw);
        validateEnvelope(cachedEnv);
        return cachedEnv;
      }
    } catch (_) {}

    throw new Error(
      'Could not load ' + target + '. Connect once to cache the encrypted vault, or ensure data.enc.json exists.'
    );
  }

  async function decryptFromUrl(passcode, url) {
    const envelope = await loadEnvelope(url);
    const result = await decryptEnvelope(envelope, passcode);
    return {
      data: result.data,
      slotIndex: result.slotIndex,
      slotLabel: result.slotLabel,
      envelope: envelope
    };
  }


  function downloadJson(obj, filename, pretty) {
    const text = typeof obj === 'string'
      ? obj
      : JSON.stringify(obj, null, pretty ? 2 : 0);
    const blob = new Blob([text], { type: 'application/json;charset=utf-8' });
    const blobUrl = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = blobUrl;
    link.download = filename || 'export.json';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(function () {
      URL.revokeObjectURL(blobUrl);
    }, 1500);
    return blob.size;
  }

  async function exportEncryptedFile(data, passcodes, filename, options) {
    const outName = filename || 'data.enc.json';
    const plaintext = typeof data === 'string' ? data : JSON.stringify(data);
    const activePasscodes = normalizePasscodes(passcodes);
    const envelope = await encryptEnvelope(plaintext, activePasscodes, options);
    const verifiedSlots = await verifyEnvelope(envelope, activePasscodes, plaintext);
    const serialized = JSON.stringify(envelope);
    const bytes = downloadJson(serialized, outName, false);
    return {
      envelope: envelope,
      filename: outName,
      bytes: bytes,
      verifiedSlots: verifiedSlots
    };
  }

  function readJsonFile(file) {
    return new Promise(function (resolve, reject) {
      if (!file) {
        reject(new Error('No file selected.'));
        return;
      }
      const reader = new FileReader();
      reader.onerror = function () {
        reject(new Error('Failed to read file.'));
      };
      reader.onload = function () {
        try {
          const text = String(reader.result || '');
          const data = JSON.parse(text);
          resolve({
            name: file.name || 'file.json',
            size: file.size || text.length,
            text: text,
            data: data
          });
        } catch (_) {
          reject(new Error('Selected file does not contain valid JSON.'));
        }
      };
      reader.readAsText(file, 'utf-8');
    });
  }

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KB';
    return (bytes / 1048576).toFixed(2) + ' MB';
  }

  function summarizePayload(data) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      return { keys: 0, items: [] };
    }
    const keys = Object.keys(data);
    const items = [];
    const checks = [
      ['days', 'Days'],
      ['flights', 'Flights'],
      ['rail', 'Rail / Bus'],
      ['trains', 'Rail / Bus'],
      ['hotels', 'Hotels'],
      ['events', 'Events'],
      ['budget', 'Budget Items'],
      ['budgetItems', 'Budget Items'],
      ['expenses', 'Expenses'],
      ['alerts', 'Alerts'],
      ['luggageChecklist', 'Checklist Items']
    ];
    const seenLabels = {};
    for (let i = 0; i < checks.length; i += 1) {
      const key = checks[i][0];
      const label = checks[i][1];
      if (!seenLabels[label] && Array.isArray(data[key])) {
        items.push({ label: label, count: data[key].length });
        seenLabels[label] = true;
      }
    }
    return {
      keys: keys.length,
      topKeys: keys,
      items: items
    };
  }

  global.TripCrypto = {
    FORMAT: FORMAT,
    VERSION: VERSION,
    DEFAULT_ITERATIONS: DEFAULT_ITERATIONS,
    SALT_BYTES: SALT_BYTES,
    IV_BYTES: IV_BYTES,
    KEY_BYTES: KEY_BYTES,
    DEFAULT_VAULT_URL: DEFAULT_VAULT_URL,
    assertWebCrypto: assertWebCrypto,
    validateEnvelope: validateEnvelope,
    bytesToBase64: bytesToBase64,
    base64ToBytes: base64ToBytes,
    deriveKek: deriveKek,
    encryptEnvelope: encryptEnvelope,
    decryptEnvelope: decryptEnvelope,
    verifyEnvelope: verifyEnvelope,
    loadEnvelope: loadEnvelope,
    decryptFromUrl: decryptFromUrl,
    downloadJson: downloadJson,
    exportEncryptedFile: exportEncryptedFile,
    readJsonFile: readJsonFile,
    formatBytes: formatBytes,
    summarizePayload: summarizePayload
  };
})(window);