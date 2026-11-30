/* 秘書月班表。瀏覽器與離線測試共用讀檔、解析、比對三個步驟。 */
const RosterImport = (() => {
  const badFile = () => new Error('讀不到完整的 Excel 班表，請重新選檔，或改用貼上。');
  const clean = value => String(value == null ? '' : value).trim();
  const pad = number => String(number).padStart(2, '0');
  const validMonth = value => /^\d{4}-(?:0[1-9]|1[0-2])$/.test(value);
  const shiftLabel = key => {
    const [date, shift] = key.split('|');
    return Number(date.slice(5, 7)) + '/' + Number(date.slice(8)) + ' ' + (shift === 'am' ? '早班' : '晚班');
  };
  const own = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

  // ZIP 中央目錄記載壓縮後的長度，即使 local header 採用 data descriptor 也能定位。
  function zipParts(bytes) {
    const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const u16 = pos => data.getUint16(pos, true);
    const u32 = pos => data.getUint32(pos, true);
    let end = bytes.length - 22;
    const limit = Math.max(0, end - 65535);
    while (end >= limit && (u32(end) !== 0x06054b50 || end + 22 + u16(end + 20) !== bytes.length)) end--;
    if (end < limit || u16(end + 4) || u16(end + 6) || u16(end + 8) !== u16(end + 10)) throw badFile();
    const parts = new Map(), count = u16(end + 10);
    let pos = u32(end + 16);
    const directoryEnd = pos + u32(end + 12);
    if (directoryEnd > end) throw badFile();
    const decoder = new TextDecoder('utf-8');
    for (let index = 0; index < count; index++) {
      if (pos + 46 > directoryEnd || u32(pos) !== 0x02014b50) throw badFile();
      const length = u16(pos + 28), name = decoder.decode(bytes.subarray(pos + 46, pos + 46 + length));
      if (parts.has(name)) throw badFile();
      parts.set(name, { offset: u32(pos + 42), packed: u32(pos + 20), size: u32(pos + 24),
        flags: u16(pos + 8), method: u16(pos + 10), crc: u32(pos + 16) });
      pos += 46 + length + u16(pos + 30) + u16(pos + 32);
      if (pos > directoryEnd) throw badFile();
    }
    const crcTable = Uint32Array.from({length: 256}, (_, value) => {
      for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
      return value;
    });
    async function xml(path) {
      const part = parts.get(path);
      if (!part || part.offset + 30 > end || u32(part.offset) !== 0x04034b50) throw badFile();
      if (part.flags & 1) throw new Error('這份 Excel 有加密，請在 Excel 開啟後改用貼上。');
      if (part.size > 32 * 1024 * 1024) throw new Error('這張工作表太大了，請只複製班表範圍，再改用貼上。');
      const start = part.offset + 30 + u16(part.offset + 26) + u16(part.offset + 28);
      if (start + part.packed > end) throw badFile();
      let content = bytes.subarray(start, start + part.packed);
      if (part.method === 8) {
        let inflate;
        try { inflate = new DecompressionStream('deflate-raw'); }
        catch { throw new Error('這個瀏覽器無法解開 Excel 檔，請改用貼上。'); }
        const reader = new Blob([content]).stream().pipeThrough(inflate).getReader();
        content = new Uint8Array(part.size);
        let filled = 0;
        try {
          while (true) {
            const {done, value} = await reader.read();
            if (done) break;
            if (filled + value.length > content.length) { await reader.cancel(); throw badFile(); }
            content.set(value, filled);
            filled += value.length;
          }
        } catch { throw badFile(); }
        if (filled !== part.size) throw badFile();
      } else if (part.method !== 0) {
        throw new Error('這份 Excel 的壓縮格式讀不到，請改用貼上。');
      }
      if (content.length !== part.size) throw badFile();
      let crc = 0xffffffff;
      for (const byte of content) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
      if (((crc ^ 0xffffffff) >>> 0) !== part.crc) throw badFile();
      const encoding = content[0] === 255 && content[1] === 254 ? 'utf-16le'
        : content[0] === 254 && content[1] === 255 ? 'utf-16be' : 'utf-8';
      try { return new TextDecoder(encoding, {fatal: true}).decode(content); }
      catch { throw badFile(); }
    }
    return {has: path => parts.has(path), xml};
  }

  function unescapeXml(text) {
    const entities = {amp: '&', lt: '<', gt: '>', apos: "'", quot: '"'};
    return text.replace(/&([^;&\s]+);/g, (_, name) => {
      if (own(entities, name)) return entities[name];
      if (!/^#(?:\d+|x[\da-f]+)$/i.test(name)) throw badFile();
      const n = name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
      if (!n || n > 0x10ffff || (n >= 0xd800 && n <= 0xdfff)) throw badFile();
      return String.fromCodePoint(n);
    });
  }

  // 依序讀 XML，不依賴瀏覽器的 DOMParser，也不執行指令、DTD 或外部實體。
  function scanXml(xml, onStart, onText, onEnd) {
    const tags = [], local = [];
    const token = /[^<]+|<!--[^]*?-->|<\?[^]*?\?>|<!\[CDATA\[[^]*?\]\]>|<\/?[\w:.-]+(?:[^<>"']|"[^"]*"|'[^']*')*>/gy;
    const attributes = /\s+([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/gy;
    let pos = 0;
    while (pos < xml.length) {
      const match = token.exec(xml);
      if (!match) throw badFile();
      pos = token.lastIndex;
      const t = match[0];
      if (t[0] !== '<') {
        if (onText) onText(unescapeXml(t), local);
        continue;
      }
      if (t.startsWith('<!--') || t.startsWith('<?')) continue;
      if (t.startsWith('<![CDATA[')) { if (onText) onText(t.slice(9, -3), local); continue; }
      if (t[1] === '/') {
        if (tags.pop() !== t.slice(2, -1).trim()) throw badFile();
        if (onEnd) onEnd(local[local.length - 1], local);
        local.pop();
        continue;
      }
      const tag = /^<([\w:.-]+)/.exec(t)[1], name = tag.split(':').pop();
      const attrs = Object.create(null);
      attributes.lastIndex = 1 + tag.length;
      let attr, stop = attributes.lastIndex;
      while ((attr = attributes.exec(t))) {
        attrs[attr[1]] = unescapeXml(attr[2] === undefined ? attr[3] : attr[2]);
        stop = attributes.lastIndex;
      }
      if (!/^\s*\/?\s*>$/.test(t.slice(stop))) throw badFile();
      tags.push(tag); local.push(name);
      if (onStart) onStart(name, attrs, local);
      if (t.endsWith('/>')) {
        if (onEnd) onEnd(name, local);
        tags.pop(); local.pop();
      }
    }
    if (tags.length) throw badFile();
  }

  function relationshipPath(base, target) {
    const pieces = target.startsWith('/') ? [] : base.split('/').slice(0, -1);
    for (const piece of target.split('/')) {
      if (!piece || piece === '.') continue;
      if (piece === '..') { if (!pieces.length) throw badFile(); pieces.pop(); }
      else pieces.push(piece);
    }
    return pieces.join('/');
  }

  function relationships(xml, base) {
    const records = new Map();
    scanXml(xml, (node, a) => {
      if (node === 'Relationship' && a.TargetMode !== 'External' && a.Id && a.Target && a.Type) {
        records.set(a.Id, {type: a.Type.split('/').pop(), path: relationshipPath(base, a.Target)});
      }
    });
    return records;
  }

  // 只採用字串本身及各段 rich text，避免把注音標示 rPh 也拼進姓名。
  function displayedText(path, container) {
    const n = path.length;
    return path[n - 1] === 't' && (path[n - 2] === container ||
      (path[n - 2] === 'r' && path[n - 3] === container));
  }

  function readStrings(xml) {
    const strings = [];
    let value = '';
    scanXml(xml, node => { if (node === 'si') value = ''; },
      (text, path) => { if (displayedText(path, 'si')) value += text; },
      node => { if (node === 'si') strings.push(value); });
    return strings;
  }

  function sheetRows(xml, strings) {
    const rows = [];
    let row = null, rowNo = 0, cell = null, column = -1;
    scanXml(xml, (node, a, path) => {
      const parent = path[path.length - 2];
      if (node === 'row' && parent === 'sheetData') {
        const next = a.r === undefined ? rowNo + 1 : Number(a.r);
        if (!Number.isInteger(next) || next <= rowNo || next > 1048576) throw badFile();
        rowNo = next; column = -1; row = []; rows[rowNo - 1] = row;
      } else if (row && node === 'c' && parent === 'row') {
        if (a.r === undefined) column++;
        else {
          const match = /^([A-Z]{1,3})(\d+)$/.exec(a.r);
          if (!match || Number(match[2]) !== rowNo) throw badFile();
          let col = 0;
          for (const ch of match[1]) col = col * 26 + ch.charCodeAt(0) - 64;
          if (col <= column + 1 || col > 16384) throw badFile();
          column = col - 1;
        }
        cell = {type: a.t, value: '', inline: ''};
      }
    }, (text, path) => {
      if (!cell) return;
      if (path[path.length - 1] === 'v' && path[path.length - 2] === 'c') cell.value += text;
      if (displayedText(path, 'is')) cell.inline += text;
    }, node => {
      if (node === 'row') row = null;
      if (node !== 'c' || !cell) return;
      let value = cell.value;
      if (cell.type === 's') {
        const idx = Number(value);
        if (!/^\d+$/.test(value) || idx >= strings.length) throw badFile();
        value = strings[idx];
      } else if (cell.type === 'inlineStr') value = cell.inline;
      // 錯誤及布林格也保留給值班記號檢查，不把 TRUE 的 1 當成早班。
      else if (cell.type === 'b') value = value === '1' ? 'TRUE' : 'FALSE';
      if (value !== '') row[column] = value;
      cell = null;
    });
    return rows;
  }

  async function readWorkbook(source) {
    if (source && typeof source.arrayBuffer === 'function') {
      try { source = await source.arrayBuffer(); }
      catch { throw new Error('讀不到這份 Excel 檔，請重新選檔，或只複製班表範圍改用貼上。'); }
    }
    const bytes = ArrayBuffer.isView(source)
      ? new Uint8Array(source.buffer, source.byteOffset, source.byteLength) : new Uint8Array(source);
    const zip = zipParts(bytes);
    let bookPath = 'xl/workbook.xml';
    if (zip.has('_rels/.rels')) {
      const root = relationships(await zip.xml('_rels/.rels'), '');
      const main = [...root.values()].find(rel => rel.type === 'officeDocument');
      if (!main) throw badFile();
      bookPath = main.path;
    }
    const name = bookPath.split('/').pop();
    const relPath = relationshipPath(bookPath, '_rels/' + name + '.rels');
    const links = relationships(await zip.xml(relPath), bookPath);
    const paths = new Map();
    scanXml(await zip.xml(bookPath), (node, attrs, path) => {
      if (node !== 'sheet' || path[path.length - 2] !== 'sheets') return;
      const id = Object.keys(attrs).find(k => k.endsWith(':id'));
      const target = links.get(attrs[id]);
      if (!target) throw badFile();
      if (target.type === 'worksheet') paths.set(attrs.name, target.path);
    });
    if (!paths.size) throw new Error('這份檔案找不到工作表，請確認選的是 Excel 班表。');
    const shared = [...links.values()].find(rel => rel.type === 'sharedStrings');
    const stringPath = shared ? shared.path : relationshipPath(bookPath, 'sharedStrings.xml');
    const strings = shared || zip.has(stringPath) ? readStrings(await zip.xml(stringPath)) : [];
    return {sheets: [...paths.keys()], async readSheet(sheetName) {
      if (!paths.has(sheetName)) throw badFile();
      return sheetRows(await zip.xml(paths.get(sheetName)), strings);
    }};
  }

  function pasteRows(text) {
    const source = String(text || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    const rows = [];
    let row = [], value = '', quoted = false, start = true;
    for (let i = 0; i < source.length; i++) {
      const char = source[i];
      if (quoted) {
        if (char === '"' && source[i + 1] === '"') { value += '"'; i++; }
        else if (char === '"' && (!source[i + 1] || /[\t\n]/.test(source[i + 1]))) quoted = false;
        else value += char;
      } else if (char === '"' && start) {
        quoted = true;
      } else if (char === '\t' || char === '\n') {
        row.push(value); value = ''; start = true;
        if (char === '\n') { rows.push(row); row = []; }
        continue;
      } else value += char;
      start = false;
    }
    row.push(value); rows.push(row);
    return rows;
  }

  function dateColumns(row) {
    const columns = new Map(), days = new Set();
    if (!row) return columns;
    for (let i = 1; i < row.length; i++) {
      const v = clean(row[i]);
      if (/合計|總計|統計|備註/.test(v)) break;
      if (!/^\d{1,2}$/.test(v)) continue;
      const day = Number(v);
      if (day < 1 || day > 31) continue;
      if (days.has(day)) break;
      columns.set(i, day); days.add(day);
    }
    return columns;
  }

  function monthIn(value) {
    const match = /(?:^|\D)(\d{1,4})\s*年\s*(\d{1,2})\s*月/.exec(value) ||
      /(?:^|\D)(\d{4})[-/.](\d{1,2})(?!\d)/.exec(value);
    if (!match) return '';
    const year = Number(match[1]) + (match[1].length <= 3 ? 1911 : 0);
    const month = year + '-' + pad(match[2]);
    return validMonth(month) ? month : '';
  }

  function detectMonth(rows, sheetName = '', now = new Date()) {
    let month = '', firstDate = '';
    // 標題位於日期表頭之前；忽略底下的日期、統計及別月備註。
    rows.some(row => {
      if (dateColumns(row).size >= 20) return true;
      return row && row.some(value => {
        const label = clean(value), candidate = monthIn(label);
        if (!candidate) return false;
        if (!firstDate) firstDate = candidate;
        if (!/班表|值班|輪值|排班/.test(label)) return false;
        month = candidate;
        return true;
      });
    });
    month = month || firstDate || monthIn(sheetName);
    if (month) return {month, fallback: false};
    const single = /(?:^|\D)(1[0-2]|0?[1-9])\s*月/.exec(sheetName);
    if (single) {
      const m = Number(single[1]);
      let year = now.getFullYear();
      if (m < now.getMonth() + 1 - 6) year++;
      if (m > now.getMonth() + 1 + 6) year--;
      return {month: year + '-' + pad(m), fallback: false};
    }
    const next = new Date(now.getFullYear(), now.getMonth() + 1, 1);
    return {month: next.getFullYear() + '-' + pad(next.getMonth() + 1), fallback: true};
  }

  function parse(rows, month) {
    const result = {month, names: [], slots: {}, errors: [], warnings: [], missing: []};
    if (!validMonth(month)) { result.errors.push('請選擇班表月份。'); return result; }
    let head = -1, columns;
    rows.some((row, i) => {
      columns = dateColumns(row);
      if (columns.size < 20) return false;
      head = i; return true;
    });
    if (head < 0) { result.errors.push('找不到日期表頭，請包含有至少 20 個日期的那一列。'); return result; }
    const monthNumber = Number(month.slice(5));
    const days = new Date(Number(month.slice(0, 4)), monthNumber, 0).getDate();
    const key = (day, shift) => month + '-' + pad(day) + '|' + shift;
    const marks = new Map([['1', 'am'], ['早', 'am'], ['上', 'am'], ['2', 'pm'], ['晚', 'pm'], ['下', 'pm']]);
    const names = new Set(), unusual = new Map();
    let first = head + 1;
    const next = rows[first] || [];
    const weekday = value => /^(?:(?:星期|週|周|禮拜)\s*)?[一二三四五六日天]$/.test(clean(value));
    if (/^(?:姓名[／/]?|星期|週次)$/.test(clean(next[0])) ||
        [...columns.keys()].filter(col => weekday(next[col])).length >= 2) first++;
    for (let i = first; i < rows.length; i++) {
      const row = rows[i] || [], name = clean(row[0]);
      if (!name || /^\p{Nd}+$|^[a-z]$/iu.test(name) || /清潔|合計|總計|統計|備註/.test(name)) break;
      for (const [column, day] of columns) {
        const value = clean(row[column]);
        if (!value || value === '0') continue;
        const shift = marks.get(value);
        if (!shift || day > days) {
          if (!unusual.has(name)) unusual.set(name, []);
          unusual.get(name).push(day > days ? monthNumber + ' 月沒有 ' + day + ' 日，已略過 ' + name + ' 的記號。' :
            name + ' 在 ' + monthNumber + '/' + day + ' 寫的「' + value + '」看不懂，這格已略過。');
          continue;
        }
        const k = key(day, shift);
        const occupants = result.slots[k] || (result.slots[k] = []);
        if (!occupants.includes(name)) occupants.push(name);
        names.add(name);
      }
    }
    for (const [name, messages] of unusual) {
      result.warnings.push(...messages.slice(0, 3));
      if (messages.length > 3) result.warnings.push(name + ' 還有 ' + (messages.length - 3) + ' 條。');
    }
    for (let day = 1; day <= days; day++) {
      const missing = ['am', 'pm'].map(shift => key(day, shift)).filter(k => !result.slots[k]);
      if (missing.length) {
        result.missing.push(...missing);
        result.warnings.push(missing.map(shiftLabel).join('、') + ' 沒排人，保留系統原值。');
      }
    }
    result.names = [...names];
    return result;
  }

  function oneCharApart(left, right) {
    let a = [...left], b = [...right];
    if (a.length > b.length) [a, b] = [b, a];
    if (b.length - a.length > 1) return false;
    let j = 0, differences = 0;
    for (let i = 0; i < a.length; i++, j++) {
      if (a[i] === b[j]) continue;
      if (++differences > 1) return false;
      if (a.length !== b.length) i--;
    }
    return differences + b.length - j === 1;
  }

  function preview(parsed, {roster = {}, known = [], protectedKeys = [], aliases = {}, winners = {}} = {}) {
    const existing = new Set([...known, ...Object.values(roster)].filter(Boolean));
    const protectedSet = new Set(protectedKeys);
    const mapping = new Map(), unknown = [], duplicates = [], changes = [];
    for (const name of parsed.names) {
      if (existing.has(name)) continue;
      const suggestions = [...existing].filter(person => oneCharApart(name, person));
      const chosen = own(aliases, name) ? aliases[name] : null;
      const resolved = suggestions.length === 0 || chosen === name || suggestions.includes(chosen);
      mapping.set(name, resolved && suggestions.includes(chosen) ? chosen : name);
      unknown.push({name, suggestions, resolved});
    }
    for (const key of Object.keys(parsed.slots).sort()) {
      const names = parsed.slots[key];
      let selected = names[0];
      if (names.length > 1) {
        const resolved = own(winners, key) && names.includes(winners[key]);
        duplicates.push({key, names, resolved});
        if (!resolved) continue;
        selected = winners[key];
      }
      const before = roster[key] || '', after = mapping.get(selected) || selected;
      if (before !== after) changes.push({key, before, after, protected: protectedSet.has(key)});
    }
    const total = Object.keys(parsed.slots).length + parsed.missing.length;
    const unchanged = total - changes.length - duplicates.filter(d => !d.resolved).length;
    const ready = !parsed.errors.length && unknown.every(u => u.resolved) && duplicates.every(d => d.resolved);
    return {total, unchanged, changes, unknown, duplicates, ready};
  }

  return {readWorkbook, pasteRows, detectMonth, parse, preview};
})();
if (typeof module !== 'undefined') module.exports = RosterImport;
