/* Local save decoding and roster conversion. No game keys are included. */
(function (root) {
  "use strict";
  const MAX_BYTES = 32 * 1024 * 1024;
  const xt = (x) => ((x << 1) ^ (x & 128 ? 283 : 0)) & 255;
  function mul(a, b) {
    let v = 0;
    for (; b; b >>= 1, a = xt(a)) if (b & 1) v ^= a;
    return v;
  }
  const sbox = new Uint8Array(256), inverse = new Uint8Array(256);
  for (let x = 0; x < 256; x++) {
    let b = 0;
    if (x) for (b = 1; mul(x, b) !== 1; b++);
    let s = 99;
    for (let i = 0; i < 5; i++) s ^= ((b << i) | (b >>> (8 - i))) & 255;
    sbox[x] = s;
    inverse[s] = x;
  }
  const mt = [9, 11, 13, 14].map((k) => Uint8Array.from({ length: 256 }, (_, x) => mul(x, k)));
  function hexKey(text) {
    if (!/^[0-9a-f]{64}$/i.test(text.trim())) throw new Error("請在設定輸入 64 位十六進位存檔金鑰。");
    return Uint8Array.from(text.trim().match(/../g), (v) => parseInt(v, 16));
  }
  // Rijndael-256 CBC: 32-byte blocks, unlike AES. The first 32 bytes are a file marker;
  // no marker constant is needed: padding, UTF-8, JSON and player schema are checked below.
  function decrypt(bytes, key) {
    if (bytes.length < 96 || (bytes.length - 64) % 32) throw new Error("不是有效的原始存檔（長度不符）。");
    const w = new Uint8Array(480);
    w.set(key);
    let rc = 1;
    for (let i = 8; i < 120; i++) {
      let t = Array.from(w.subarray(4 * i - 4, 4 * i));
      if (i % 8 === 0) {
        t = [sbox[t[1]] ^ rc, sbox[t[2]], sbox[t[3]], sbox[t[0]]];
        rc = xt(rc);
      } else if (i % 8 === 4) t = t.map((v) => sbox[v]);
      for (let j = 0; j < 4; j++) w[i * 4 + j] = w[(i - 8) * 4 + j] ^ t[j];
    }
    const out = new Uint8Array(bytes.length - 64), shifts = [0, 1, 3, 4];
    let s = new Uint8Array(32), t = new Uint8Array(32);
    const [m9, m11, m13, m14] = mt;
    for (let pos = 64; pos < bytes.length; pos += 32) {
      for (let i = 0; i < 32; i++) s[i] = bytes[pos + i] ^ w[448 + i];
      for (let round = 13; round >= 0; round--) {
        for (let c = 0; c < 8; c++) for (let r = 0; r < 4; r++)
          t[c * 4 + r] = inverse[s[((c - shifts[r] + 8) % 8) * 4 + r]] ^ w[round * 32 + c * 4 + r];
        if (round) for (let c = 0; c < 32; c += 4) {
          const a = t[c], b = t[c + 1], d = t[c + 2], e = t[c + 3];
          s[c] = m14[a] ^ m11[b] ^ m13[d] ^ m9[e];
          s[c + 1] = m9[a] ^ m14[b] ^ m11[d] ^ m13[e];
          s[c + 2] = m13[a] ^ m9[b] ^ m14[d] ^ m11[e];
          s[c + 3] = m11[a] ^ m13[b] ^ m9[d] ^ m14[e];
        } else [s, t] = [t, s];
      }
      for (let i = 0; i < 32; i++) out[pos - 64 + i] = s[i] ^ bytes[pos - 32 + i];
    }
    const pad = out[out.length - 1];
    if (!pad || pad > 32 || !out.subarray(out.length - pad).every((v) => v === pad)) throw new Error("金鑰不符或存檔已損壞。");
    return out.subarray(0, out.length - pad);
  }
  async function decode(bytes, keyText) {
    if (bytes.length > MAX_BYTES) throw new Error("檔案超過 32 MiB。");
    if (bytes[0] === 31 && bytes[1] === 139) {
      if (typeof DecompressionStream === "undefined") throw new Error("此瀏覽器不支援 gzip，請先解壓縮。");
      const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip")).getReader();
      const chunks = []; let size = 0;
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          size += value.length;
          if (size > MAX_BYTES) throw new Error("解壓縮後超過 32 MiB。");
          chunks.push(value);
        }
      } finally { await reader.cancel(); }
      bytes = new Uint8Array(size);
      let off = 0; for (const chunk of chunks) { bytes.set(chunk, off); off += chunk.length; }
    }
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let text;
    try { text = decoder.decode(bytes); } catch (_) { /* encrypted */ }
    if (!text || !text.trimStart().startsWith("{")) text = decoder.decode(decrypt(bytes, hexKey(keyText)));
    // Preserve int64 identifiers as decimal text, even on engines without JSON.parse source context.
    text = text.replace(/("_(?:profileId|accountid)"\s*:\s*)(\d+)(?=\s*[,}])/g, '$1"$2"');
    let doc;
    try { doc = JSON.parse(text); } catch (_) { throw new Error("無法解析存檔 JSON。"); }
    const p = doc && (doc._player || doc);
    if (!p || typeof p !== "object") throw new Error("此檔案沒有玩家資料。");
    if (!Array.isArray(p._memberCards) || !Array.isArray(p._supportCards)) throw new Error("此檔案沒有玩家卡片資料（可能是設定檔）。");
    return p;
  }
  function mapPlayer(p, m) {
    const int = (v, min, max) => {
      const n = typeof v === "number" ? v : typeof v === "string" && /^\d+$/.test(v) ? Number(v) : NaN;
      if (!Number.isSafeInteger(n) || n < min || n > max) throw new Error("欄位數值無效或超出範圍。");
      return n;
    };
    const level = (exp, rows, field) => {
      exp = int(exp, 0, Number.MAX_SAFE_INTEGER);
      const list = rows.slice().sort((a, b) => a._exp - b._exp);
      let v;
      for (const r of list) if (r._exp <= exp) v = r[field];
      if (!v) throw new Error("經驗值沒有對應等級。");
      return v;
    };
    const profileId = String(p._profileId || "");
    if (!/^[1-9]\d{0,18}$/.test(profileId) || BigInt(profileId) > 9223372036854775807n ||
      (typeof p._profileId === "number" && !Number.isSafeInteger(p._profileId))) throw new Error("玩家 ID 無效。");
    const members = {}, snaps = {}, characterRanks = {}, bandItems = {};
    const issues = [];
    const each = (list, table, fn) => {
      if (!Array.isArray(list)) throw new Error("存檔缺少完整的角色或樂團道具清單。");
      const seen = new Set();
      for (const r of list) {
        try {
          const id = int(r && r._masterId, 1, Number.MAX_SAFE_INTEGER);
          if (seen.has(id)) throw new Error("重複 ID " + id);
          seen.add(id);
          const card = table.get(id);
          if (!card) throw new Error("目前區服資料沒有 ID " + id);
          fn(r, id, card);
        } catch (e) { issues.push(e.message); }
      }
    };
    each(p._memberCards, m.memberCards, (r, id, c) => {
      const awake = int(r._awakeCount, 1, 5);
      const lv = level(r._exp, m.t.MasterMemberCardLevel.filter((x) => x._group === c._memberCardLevelGroup), "_level");
      const maxAwake = Math.max(1, ...m.t.MasterMemberCardAwake.filter((x) => x._group === c._memberCardAwakeGroup).map((x) => x._awakeCount));
      if (awake > maxAwake || lv > (m.levelLimit.get(c._rarity + ":" + awake) || 1)) throw new Error("特訓或等級超過上限：" + id);
      members[id] = { level: lv, awake, rank: int(r._rank, 1, 5),
        skillLevel: int(r._liveSkillLevel, 1, m.liveSkillMaxLevel.get(c._liveSkillID) || 1),
        gekisouSkillLevel: int(r._performanceSkillLevel, 1, m.gekisouSkillMaxLevel.get(c._gekisouSkillID) || 1) };
    });
    each(p._supportCards, m.snaps, (r, id, c) => {
      const rank = int(r._rank, 1, 5);
      const lv = level(r._exp, m.t.MasterSupportCardLevel.filter((x) => x._group === c._supportCardLevelGroup), "_level");
      const cap = m.supportRank.get(c._supportCardRankGroup + ":" + rank);
      if (!cap || lv > cap._limitLevel) throw new Error("快照等級超過上限：" + id);
      snaps[id] = { level: lv, rank };
    });
    each(p._characters, m.characters, (r, id) => {
      characterRanks[id] = level(r._exp, m.t.MasterCharacterRank, "_rank");
    });
    each(p._bandItems, new Map(m.t.MasterBandItem.map((r) => [r._id, r])), (r, id) => {
      const lv = int(r._level, 0, 50);
      if (lv && !m.bandItemEffects.has(id + ":" + lv)) throw new Error("樂團道具沒有對應等級：" + id);
      bandItems[id] = lv;
    });
    for (const [id, c] of m.characters) if (!c._isNonPlayable && !(id in characterRanks)) characterRanks[id] = 1;
    for (const r of m.t.MasterBandItem) if (!(r._id in bandItems)) bandItems[r._id] = 0;
    return { members, snaps, characterRanks, bandItems, issues,
      name: typeof p._name === "string" ? p._name : "", profileId: String(p._profileId || "") };
  }
  const api = { decode, mapPlayer, hexKey, decrypt, MAX_BYTES };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.SaveFile = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
