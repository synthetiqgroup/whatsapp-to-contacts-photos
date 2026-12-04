/**
 * ECDSA P-256 / SHA-256 signature verification (verification only: no secret is handled here).
 * Apps Script has no native ECDSA, so this is a small BigInt implementation (V8 runtime).
 * Signatures are DER-encoded, as produced by Android's keystore (`SHA256withECDSA`).
 * Tested against Node's crypto in apps-script/test/p256.test.mjs.
 */

// The Apps Script parser rejects BigInt literals (`1n`): small constants are built with BigInt().
const B0_ = BigInt(0), B1_ = BigInt(1), B2_ = BigInt(2), B3_ = BigInt(3), B4_ = BigInt(4), B8_ = BigInt(8);

const P256_ = {
  p: BigInt('0xffffffff00000001000000000000000000000000ffffffffffffffffffffffff'),
  b: BigInt('0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604b'),
  n: BigInt('0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551'),
  gx: BigInt('0x6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296'),
  gy: BigInt('0x4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5'),
};

/**
 * True when `signatureBase64` (DER) is a valid signature of the UTF-8 string `message`
 * by the public key {x, y} (hex strings). Never throws on malformed input: returns false.
 */
function p256Verify_(publicKey, message, signatureBase64) {
  let q, rs;
  try {
    q = p256PublicKey_(publicKey);
    rs = p256ParseDer_(bytesOf_(Utilities.base64Decode(signatureBase64)));
  } catch (err) {
    return false;
  }
  const n = P256_.n;
  const r = rs.r, s = rs.s;
  if (r < B1_ || r >= n || s < B1_ || s >= n) return false;

  const digest = bytesOf_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, message, Utilities.Charset.UTF_8));
  const e = bytesToBigInt_(digest); // 256-bit hash, same size as n: no truncation needed
  const w = modPow_(s, n - B2_, n);
  const u1 = (e * w) % n;
  const u2 = (r * w) % n;

  const point = p256ToAffine_(p256DoubleScalarMul_(u1, u2, q));
  if (!point) return false; // point at infinity
  return point.x % n === r;
}

/** Validated public key: coordinates in range and point on the curve. Throws otherwise. */
function p256PublicKey_(key) {
  const hex = /^[0-9a-fA-F]{1,64}$/;
  if (!key || !hex.test(key.x) || !hex.test(key.y)) throw new Error('Invalid public key format');
  const x = BigInt('0x' + key.x), y = BigInt('0x' + key.y);
  const p = P256_.p;
  if (x >= p || y >= p) throw new Error('Public key out of range');
  const rhs = mod_(x * x * x - B3_ * x + P256_.b, p);
  if (mod_(y * y, p) !== rhs) throw new Error('Public key is not on the P-256 curve');
  return { x: x, y: y };
}

/** Strict DER: SEQUENCE { INTEGER r, INTEGER s }, minimal positive integers, no trailing bytes. */
function p256ParseDer_(bytes) {
  let i = 0;
  if (bytes.length < 8 || bytes.length > 72 || bytes[i++] !== 0x30) throw new Error('Not a DER sequence');
  const length = bytes[i++];
  if (length & 0x80 || length !== bytes.length - 2) throw new Error('Bad DER length');
  const readInteger = function () {
    if (bytes[i++] !== 0x02) throw new Error('Not a DER integer');
    const len = bytes[i++];
    if (len === 0 || len > 33 || i + len > bytes.length) throw new Error('Bad DER integer length');
    const value = bytes.slice(i, i + len);
    i += len;
    if (value[0] & 0x80) throw new Error('Negative DER integer');
    if (len > 1 && value[0] === 0 && !(value[1] & 0x80)) throw new Error('Non-minimal DER integer');
    return bytesToBigInt_(value);
  };
  const r = readInteger();
  const s = readInteger();
  if (i !== bytes.length) throw new Error('Trailing DER bytes');
  return { r: r, s: s };
}

/* ---------- Curve arithmetic, Jacobian coordinates (a = -3); Z = 0 is the point at infinity ---------- */

function p256Double_(P) {
  const p = P256_.p;
  if (P.z === B0_ || P.y === B0_) return { x: B0_, y: B1_, z: B0_ };
  const delta = mod_(P.z * P.z, p);
  const gamma = mod_(P.y * P.y, p);
  const beta = mod_(P.x * gamma, p);
  const alpha = mod_(B3_ * (P.x - delta) * (P.x + delta), p);
  const x3 = mod_(alpha * alpha - B8_ * beta, p);
  const z3 = mod_((P.y + P.z) * (P.y + P.z) - gamma - delta, p);
  const y3 = mod_(alpha * (B4_ * beta - x3) - B8_ * gamma * gamma, p);
  return { x: x3, y: y3, z: z3 };
}

function p256Add_(P, Q) {
  const p = P256_.p;
  if (P.z === B0_) return Q;
  if (Q.z === B0_) return P;
  const z1z1 = mod_(P.z * P.z, p);
  const z2z2 = mod_(Q.z * Q.z, p);
  const u1 = mod_(P.x * z2z2, p);
  const u2 = mod_(Q.x * z1z1, p);
  const s1 = mod_(P.y * Q.z * z2z2, p);
  const s2 = mod_(Q.y * P.z * z1z1, p);
  const h = mod_(u2 - u1, p);
  const r = mod_(B2_ * (s2 - s1), p);
  if (h === B0_) return r === B0_ ? p256Double_(P) : { x: B0_, y: B1_, z: B0_ };
  const i = mod_(B4_ * h * h, p);
  const j = mod_(h * i, p);
  const v = mod_(u1 * i, p);
  const x3 = mod_(r * r - j - B2_ * v, p);
  const y3 = mod_(r * (v - x3) - B2_ * s1 * j, p);
  const z3 = mod_(((P.z + Q.z) * (P.z + Q.z) - z1z1 - z2z2) * h, p);
  return { x: x3, y: y3, z: z3 };
}

/** u1·G + u2·Q (Shamir's trick). */
function p256DoubleScalarMul_(u1, u2, q) {
  const G = { x: P256_.gx, y: P256_.gy, z: B1_ };
  const Q = { x: q.x, y: q.y, z: B1_ };
  const GQ = p256Add_(G, Q);
  let R = { x: B0_, y: B1_, z: B0_ };
  const bits = Math.max(u1.toString(2).length, u2.toString(2).length);
  for (let k = bits - 1; k >= 0; k--) {
    R = p256Double_(R);
    const b1 = (u1 >> BigInt(k)) & B1_;
    const b2 = (u2 >> BigInt(k)) & B1_;
    if (b1 && b2) R = p256Add_(R, GQ);
    else if (b1) R = p256Add_(R, G);
    else if (b2) R = p256Add_(R, Q);
  }
  return R;
}

function p256ToAffine_(P) {
  if (P.z === B0_) return null;
  const p = P256_.p;
  const zInv = modPow_(P.z, p - B2_, p);
  const zInv2 = mod_(zInv * zInv, p);
  return { x: mod_(P.x * zInv2, p), y: mod_(P.y * zInv2 * zInv, p) };
}

/* ---------- Helpers ---------- */

function mod_(a, m) {
  const r = a % m;
  return r < B0_ ? r + m : r;
}

function modPow_(base, exp, m) {
  let result = B1_;
  base = mod_(base, m);
  while (exp > B0_) {
    if (exp & B1_) result = (result * base) % m;
    base = (base * base) % m;
    exp >>= B1_;
  }
  return result;
}

/** Apps Script byte arrays are signed (-128..127): normalize to 0..255. */
function bytesOf_(signedBytes) {
  return Array.prototype.map.call(signedBytes, function (b) { return b & 0xff; });
}

function bytesToBigInt_(bytes) {
  let v = B0_;
  for (let i = 0; i < bytes.length; i++) v = (v << B8_) | BigInt(bytes[i]);
  return v;
}
