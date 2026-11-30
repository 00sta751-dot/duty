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

  // Older LINE WebViews have File/Blob but no DecompressionStream. A ZIP entry
  // contains one raw DEFLATE stream. Never grow beyond its checked directory size.
  function inflateZipPart(packed, size) {
    const output = new Uint8Array(size);
    let bit = 0, written = 0;
    function read(width) {
      if (bit + width > packed.length * 8) throw badFile();
      const byte = Math.floor(bit / 8), offset = bit % 8;
      const chunk = packed[byte] | (packed[byte + 1] << 8) | (packed[byte + 2] << 16);
      bit += width;
      return (chunk >>> offset) & ((1 << width) - 1);
    }
    // Canonical Huffman codes are read most-significant bit first.
    function tree(lengths) {
      const counts = Array(16).fill(0), codes = Array(16).fill(0), symbols = new Map();
      for (const n of lengths) if (n) counts[n]++;
      let code = 0, longest = 0;
      for (let n = 1; n <= 15; n++) {
        code = (code + counts[n - 1]) * 2;
        if (code + counts[n] > 2 ** n) throw badFile();
        codes[n] = code;
        if (counts[n]) longest = n;
      }
      lengths.forEach((width, symbol) => {
        if (width) symbols.set((1 << width) + codes[width]++, symbol);
      });
      return {symbols, longest};
    }
    function decode(table) {
      let code = 1;
      for (let width = 1; width <= table.longest; width++) {
        code = (code << 1) | read(1);
        const symbol = table.symbols.get(code);
        if (symbol !== undefined) return symbol;
      }
      throw badFile();
    }
    function dynamicTrees() {
      const nl = read(5) + 257, nd = read(5) + 1, nc = read(4) + 4;
      if (nl > 286) throw badFile();
      const order = [16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1,15];
      const sizes = Array(19).fill(0);
      for (let i = 0; i < nc; i++) sizes[order[i]] = read(3);
      const alphabet = tree(sizes), lengths = [];
      while (lengths.length < nl + nd) {
        const symbol = decode(alphabet);
        if (symbol < 16) { lengths.push(symbol); continue; }
        if (symbol === 16 && !lengths.length) throw badFile();
        const count = symbol === 16 ? read(2) + 3 : symbol === 17 ? read(3) + 3 : read(7) + 11;
        if (lengths.length + count > nl + nd) throw badFile();
        const value = symbol === 16 ? lengths[lengths.length - 1] : 0;
        for (let i = 0; i < count; i++) lengths.push(value);
      }
      if (!lengths[256]) throw badFile();
      return [tree(lengths.slice(0, nl)), tree(lengths.slice(nl))];
    }
    const bases = [3,4,5,6,7,8,9,10,11,13,15,17,19,23,27,31,35,43,51,59,67,83,99,115,131,163,195,227,258];
    let fixed, final;
    do {
      final = read(1);
      const kind = read(2);
      if (kind === 0) {
        bit = Math.ceil(bit / 8) * 8;
        const length = read(16);
        if ((length ^ read(16)) !== 65535 || written + length > size || bit / 8 + length > packed.length) throw badFile();
        output.set(packed.subarray(bit / 8, bit / 8 + length), written);
        bit += length * 8; written += length;
        continue;
      }
      if (kind === 3) throw badFile();
      if (kind === 1 && !fixed) fixed = [
        tree(Array.from({length:288}, (_, i) => i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8)), tree(Array(32).fill(5))
      ];
      const [literal, distance] = kind === 1 ? fixed : dynamicTrees();
      while (true) {
        const symbol = decode(literal);
        if (symbol === 256) break;
        if (symbol < 256) {
          if (written >= size) throw badFile();
          output[written++] = symbol;
          continue;
        }
        const index = symbol - 257;
        if (index >= bases.length) throw badFile();
        const extra = index < 8 || index === 28 ? 0 : Math.floor(index / 4) - 1;
        const length = bases[index] + read(extra);
        const slot = decode(distance);
        if (slot > 29) throw badFile();
        const bits = slot < 4 ? 0 : Math.floor(slot / 2) - 1;
        const back = slot < 4 ? slot + 1 : ((2 + (slot % 2)) << bits) + 1 + read(bits);
        if (back > written || written + length > size) throw badFile();
        for (let i = 0; i < length; i++, written++) output[written] = output[written - back];
      }
    } while (!final);
    if (written !== size || Math.ceil(bit / 8) !== packed.length) throw badFile();
    return output;
  }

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
        try { if (typeof DecompressionStream === 'function') inflate = new DecompressionStream('deflate-raw'); } catch { /* older WebView */ }
        if (!inflate) content = inflateZipPart(content, part.size);
        else {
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
        }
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
    const sharedXml = shared || zip.has(stringPath) ? await zip.xml(stringPath) : '';
    const strings = sharedXml ? readStrings(sharedXml) : [];
    let richStrings, palette;
    return {sheets: [...paths.keys()], async readSheet(sheetName) {
      if (!paths.has(sheetName)) throw badFile();
      return sheetRows(await zip.xml(paths.get(sheetName)), strings);
    }, async readStoreSheet(sheetName) {
      if (!paths.has(sheetName)) throw badFile();
      if (!richStrings) richStrings = readRichStrings(sharedXml);
      if (!palette) {
        const styles = [...links.values()].find(rel => rel.type === 'styles');
        palette = styles ? readPalette(await zip.xml(styles.path)) : [];
      }
      const layout = storeSheetLayout(await zip.xml(paths.get(sheetName)), sheetName, richStrings, palette);
      const title = rosterTitle(layout);
      return title ? parseSheet(layout, title) : null;
    }};
  }

  function fontColor(attrs) {
    if (attrs.rgb) return '#' + attrs.rgb.slice(-6).toUpperCase();
    return Object.keys(attrs).sort().map(key => key + '=' + attrs[key]).join(',') || null;
  }

  function readPalette(xml) {
    const fonts = [], palette = [];
    scanXml(xml, (node, attrs, path) => {
      const parent = path[path.length - 2];
      if (node === 'font' && parent === 'fonts') fonts.push(null);
      if (node === 'color' && parent === 'font') fonts[fonts.length - 1] = fontColor(attrs);
      if (node === 'xf' && parent === 'cellXfs') palette.push(fonts[Number(attrs.fontId || 0)] || null);
    });
    return palette;
  }

  function appendRun(runs, text, color) {
    text = text.replace(/\r\n?/g, '\n');
    if (text) runs.push(color ? {text, color} : {text});
  }

  function readRichStrings(xml) {
    const strings = [];
    let runs = [], color = null;
    scanXml(xml, (node, attrs, path) => {
      if (node === 'si') runs = [];
      if (node === 'r' || node === 'si') color = null;
      if (node === 'color' && path[path.length - 2] === 'rPr') color = fontColor(attrs);
    }, (text, path) => {
      if (displayedText(path, 'si')) appendRun(runs, text, color);
    }, node => { if (node === 'si') strings.push(runs); });
    return strings;
  }

  function storeSheetLayout(xml, name, strings, palette) {
    const cells = [], merges = [];
    let cell = null, value = '', color = null;
    scanXml(xml, (node, attrs, path) => {
      if (node === 'mergeCell' && attrs.ref) merges.push(attrs.ref);
      if (node === 'c' && path[path.length - 2] === 'row') {
        cell = {ref: attrs.r, type: attrs.t, runs: [], color: palette[Number(attrs.s || 0)] || null};
        value = ''; color = null;
      }
      if (node === 'r') color = null;
      if (node === 'color' && path[path.length - 2] === 'rPr') color = fontColor(attrs);
    }, (text, path) => {
      if (!cell) return;
      if (displayedText(path, 'is')) appendRun(cell.runs, text, color);
      if (path[path.length - 1] === 'v') value += text;
    }, node => {
      if (node !== 'c' || !cell) return;
      if (cell.type === 's') cell.runs = strings[Number(value)] || [];
      else if (cell.type !== 'inlineStr') appendRun(cell.runs, value);
      if (cell.ref && cell.runs.some(run => run.text.trim())) cells.push(cell);
      cell = null;
    });
    return prepare({cells, merges, name});
  }

  const store = '農十六美家店';
  const compact = value => value.replace(/\s+/g, '');
  const rulePattern = /^(\d{1,2})\s*[.．、)）]\s*(\S[\s\S]*)$/u;
  const namePattern = /^[\p{Script=Han}·]{1,5}$/u;
  const notePattern = /^(?:[\dA-Za-z]+[-－])?[\d]+[F樓](?:[之-]\d+)?$/i;
  const labels = {
    events: /^(?:每日)?(?:特別行程|特別活動|行程)[:：]?$/,
    birthdays: /^(?:本月|當月)?(?:壽星|生日)[:：]?$/,
    rotations: /^責任(?:秘書|輪審|輪值)[:：]?$/,
    notices: /^注意事項[:：]?/,
    cleaning: /^(?:(?:\d{1,3}年)?\d{1,2}月(?:份)?|本月|當月)?清潔(?:區域|分區)(?:分配)?[:：]?$/,
    rules: /^值班(?:規矩|規則|須知)(?:[:：])?$/
  };

  function position(ref) {
    const match = /^([A-Z]+)([1-9]\d*)$/.exec(ref);
    if (!match) throw new Error('無法識別儲存格 ' + ref);
    let col = 0;
    for (const letter of match[1]) col = col * 26 + letter.charCodeAt(0) - 64;
    return {row: Number(match[2]), col};
  }

  function prepare(sheet) {
    const spans = new Map();
    for (const range of sheet.merges) {
      const [anchor, end = anchor] = range.split(':');
      spans.set(anchor, position(end));
    }
    const cells = sheet.cells.map(c => {
      const pos = position(c.ref);
      const end = spans.get(c.ref) || pos;
      return {...c, ...pos, bottom: end.row, right: end.col,
        text: c.runs.map(r => r.text).join('').trim()};
    }).sort((a, b) => a.row - b.row || a.col - b.col);
    return {name: sheet.name, cells};
  }

  function getSection(anchor) {
    return {status: anchor ? 'empty' : 'missing', confidence: anchor ? 'high' : 'review',
      source: anchor?.ref || null, items: []};
  }

  function flag(result, group, field, source, reason) {
    result.review.push({group, field, source, reason});
    if (result[group]?.items) {
      if (result[group].status !== 'missing') result[group].status = 'review';
      result[group].confidence = 'review';
    }
  }

  function dateMap(sheet, month, result) {
    const headers = sheet.cells.filter(c => compact(c.text) === '日期');
    const countDays = month ? new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).getUTCDate() : 31;
    let best = null;
    for (const anchor of headers) {
      const columns = new Map(), byDay = new Map(), invalid = [];
      let rightEdge = null;
      for (const c of sheet.cells.filter(c => c.row === anchor.row && c.col > anchor.col)) {
        if (/總計|合計|日期|備註/.test(c.text)) { rightEdge = c.col - 1; break; }
        const match = /^(\d{1,2})(?:日)?$/.exec(c.text);
        const day = match ? Number(match[1]) : 0;
        columns.set(c.col, null);
        if (day < 1 || day > countDays) { invalid.push(c.ref); continue; }
        const same = byDay.get(day) || [];
        same.push(c);
        byDay.set(day, same);
      }
      if (!best || byDay.size > best.byDay.size) best = {columns, byDay, invalid, anchor, rightEdge};
    }
    if (!best) {
      flag(result, 'calendar', 'dates', null, '找不到日期表頭，請核對原表。');
      return {days: new Map(), rightEdge: null};
    }
    const {columns, byDay, invalid, anchor, rightEdge} = best;
    for (const [day, cells] of byDay) {
      if (cells.length === 1) columns.set(cells[0].col, day);
      else flag(result, 'calendar', 'dates', cells.map(c => c.ref), day + ' 日出現多次，各格日期保留待確認。');
    }
    if (invalid.length || byDay.size !== countDays)
      flag(result, 'calendar', 'dates', invalid.length ? invalid : anchor.ref, '日期表頭不完整，請核對未對上的日期。');
    return {days: columns, rightEdge: rightEdge ?? (columns.size ? Math.max(...columns.keys()) : null)};
  }

  function colorCategory(color) {
    if (!color) return 'default';
    if (!/^#[0-9A-F]{6}$/i.test(color)) return 'unknown';
    const red = parseInt(color.slice(1, 3), 16);
    const green = parseInt(color.slice(3, 5), 16);
    const blue = parseInt(color.slice(5), 16);
    if (red - Math.max(green, blue) > 48) return 'red';
    if (blue - Math.max(red, green) > 48) return 'blue';
    return red === green && red === blue ? 'default' : 'other';
  }

  function eventLines(cell) {
    const lines = [{text: '', colors: new Set()}];
    for (const run of cell.runs) {
      const parts = run.text.replace(/\r\n?/g, '\n').split('\n');
      for (let i = 0; i < parts.length; i++) {
        if (i) lines.push({text: '', colors: new Set()});
        const line = lines[lines.length - 1];
        line.text += parts[i];
        if (parts[i].trim()) line.colors.add(run.color || cell.color || null);
      }
    }
    return lines.filter(line => line.text.trim()).map(line => {
      const raw = line.text.trim();
      const sourceColors = [...line.colors];
      const colors = [...new Set(sourceColors.map(colorCategory))];
      const color = colors.length === 1 ? colors[0] : 'mixed';
      return {name: raw.replace(/[★☆＊*]/gu, '').trim(), raw, color, sourceColors, starred: /[★☆＊*]/u.test(raw)};
    });
  }

  function dailySection(result, key, anchor, sheet, days, rightEdge) {
    if (!anchor) return;
    const section = result[key];
    const cells = sheet.cells.filter(c => c.row >= anchor.row && c.row <= anchor.bottom &&
      c.col > anchor.col && c.col <= rightEdge);
    if (!days.size) flag(result, key, 'date', anchor.ref, '找不到日期欄，需核對原表。');
    for (const c of cells) {
      const day = days.get(c.col);
      const date = day && result.month ? result.month + '-' + pad(day) : null;
      const ambiguousDate = !date || [...days.keys()].some(col => col > c.col && col <= c.right);
      if (ambiguousDate) flag(result, key, 'date', c.ref, '日期無法唯一定位，保留原文供確認。');
      let entries;
      if (key === 'events') entries = eventLines(c);
      else entries = c.text.split(/[、，,／/\n；;]+/u).map(n => n.trim()).filter(Boolean).map(name => ({name}));
      for (const entry of entries) {
        const unsure = key === 'events' ? !entry.name || ['mixed', 'unknown', 'other'].includes(entry.color)
          : !namePattern.test(entry.name);
        if (unsure) flag(result, key, key === 'events' ? 'name/color' : 'name', c.ref,
          '原文的姓名、行程名稱或字色需要人工辨認。');
        section.items.push({...entry, date: ambiguousDate ? null : date, source: c.ref,
          confidence: unsure || ambiguousDate ? 'review' : 'high'});
      }
    }
  }

  const digits = '一二三四五六日';
  function weekdayNumbers(text) {
    const simplified = text.replace(/星期|禮拜|週|周|\s/g, '').replace(/天/g, '日');
    const result = new Set();
    for (const m of simplified.matchAll(/([一二三四五六日])(?:[至到~～－-]([一二三四五六日]))?/g)) {
      let n = digits.indexOf(m[1]) + 1;
      const end = m[2] ? digits.indexOf(m[2]) + 1 : n;
      result.add(n);
      while (n !== end) { n = n % 7 + 1; result.add(n); }
    }
    return [...result].sort((a, b) => a - b);
  }

  function noticesSection(result, anchor, sheet, firstRule) {
    const sec = result.notices;
    Object.assign(sec, {leaveDays: null, avoidWeekdays: [], hours: [], summaryHours: []});
    if (!anchor) return;
    const last = firstRule?.row ?? Infinity;
    const candidates = sheet.cells.filter(c => c.col === anchor.col && c.row >= anchor.row && c.row < last);
    // A column may continue into other sections when the side-by-side layout changes.
    const lines = [];
    for (const c of candidates) {
      if (c !== anchor && Object.values(labels).some(regex => regex.test(compact(c.text)))) break;
      if (c !== anchor && ['日期','姓名/'].includes(compact(c.text))) break;
      for (const text of c.text.split(/\r?\n/).map(t => t.trim()).filter(Boolean)) {
        const raw = text.replace(/^注意事項\s*[:：]?\s*/, '');
        if (raw) lines.push({raw, source: c.ref});
      }
    }
    const hoursPattern = /(早|晚)(?:班)?\s*[)）(（]?\s*(\d{1,2}[:：]\d{2})\s*[-~－～至–—]\s*(\d{1,2}[:：]\d{2})/g;
    const clock = s => s.replace('：', ':').padStart(5, '0');
    for (const {raw, source} of lines) {
      let kind = 'note', confidence = 'high';
      const leave = /排休\s*(\d{1,2})\s*[天日]/.exec(raw);
      if (leave) {
        kind = 'leaveDays';
        const value = Number(leave[1]);
        if (sec.leaveDays !== null && sec.leaveDays !== value) {
          confidence = 'review';
          flag(result, 'notices', kind, source, '表內有不同的本月排休天數，採用前請確認。');
        } else sec.leaveDays = value;
      } else if (/(?:不要|不宜|不得|不可|避免).*排休/.test(raw)) {
        kind = 'avoidWeekdays';
        const days = weekdayNumbers(raw);
        if (!days.length) {
          confidence = 'review';
          flag(result, 'notices', kind, source, '排休提醒缺可辨識的星期，請確認原文。');
        }
        sec.avoidWeekdays = [...new Set([...sec.avoidWeekdays, ...days])].sort((a,b) => a-b);
      } else {
        const matches = [...raw.matchAll(hoursPattern)];
        let cursor = 0, scope = {days: [], valid: true, scoped: false};
        for (const m of matches) {
          // A weekday label scopes the following shift(s) until another label appears.
          // Only a punctuation-only gap inherits the previous shift's weekday group.
          const prefix = raw.slice(cursor, m.index).replace(/值班時間[：:]?/g, '')
            .replace(/^[\s，,；;、。()（）:：]+|[\s，,；;、。()（）:：]+$/g, '').replace(/\s+/g, '');
          cursor = m.index + m[0].length;
          if (prefix) {
            const days = weekdayNumbers(prefix);
            const expression = /^(?:(?:星期|禮拜|週|周)?[一二三四五六日天])(?:(?:[.．、,，/~～至到和及與－-]|以及)(?:星期|禮拜|週|周)?[一二三四五六日天])*$/u;
            const valid = expression.test(prefix) && days.length > 0;
            scope = {days: valid ? days : [], valid, scoped: true};
          }
          kind = scope.scoped ? 'hours' : 'summaryHours';
          const start = clock(m[2]), end = clock(m[3]);
          const valid = scope.valid && [start, end].every(time => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) && start < end;
          sec[kind].push({weekdays: scope.days, shift: m[1] === '早' ? 'am' : 'pm', start, end, source,
            confidence: valid ? 'high' : 'review'});
          if (!valid) {
            confidence = 'review';
            flag(result, 'notices', kind, source, '時段適用的星期或起訖無法確定，請核對。');
          }
        }
      }
      sec.items.push({kind, raw, source, confidence});
    }
    for (const key of ['leaveDays','avoidWeekdays','hours']) {
      if (sec[key] === null || (Array.isArray(sec[key]) && !sec[key].length))
        flag(result, 'notices', key, anchor.ref, '來源未能辨認完整欄位，保留原文供確認。');
    }
    // Preserve both the unqualified overview and the specific day exceptions.
    for (const hour of sec.summaryHours) {
      const differs = sec.hours.find(h => h.shift === hour.shift && (h.start !== hour.start || h.end !== hour.end));
      if (differs && !result.review.some(r => r.group === 'notices' && r.field === 'hoursSummary'))
        flag(result, 'notices', 'hoursSummary', [hour.source, differs.source], '總述和分日明細有不同時段，預覽採分日明細，請核對例外。');
    }
  }

  function numberedLines(c) {
    return c.text.split(/\r?\n/).some(line => rulePattern.test(line.trim()));
  }

  function ruleSection(result, anchor, sheet, noticeAnchor) {
    const context = anchor || noticeAnchor;
    if (!context) return null;
    const numbered = sheet.cells.filter(c => c.col === context.col && c.row >= context.row && numberedLines(c));
    if (!numbered.length) return null;
    // This template prints the rules immediately below the notices without a heading.
    // Only recognize that fallback if the numbers and the duty-specific wording agree.
    if (!anchor && !(numbered.length >= 2 && /^1\s*[.．、)）]/.test(numbered[0].text) &&
        numbered.some(c => /值班|早值|晚值|交班|調班|臨時帶看/.test(c.text)))) return null;
    const col = context.col;
    const section = result.rules = getSection(anchor || numbered[0]);
    const at = numbered[0];
    const area = sheet.cells.filter(c => c.col === col && c.row >= at.row);
    let previous = null, lastRow = -Infinity;
    const drafts = [];
    for (const cell of area) {
      for (const line of cell.text.split(/\r?\n/).map(s => s.trim()).filter(Boolean)) {
        const match = rulePattern.exec(line);
        if (match) {
          previous = {number: Number(match[1]), text: match[2], sources: [cell.ref], source: cell.ref, confidence: 'high'};
          drafts.push(previous);
        } else if (previous && cell.row <= lastRow + 1 && !Object.values(labels).some(re => re.test(compact(line)))) {
          previous.text += '\n' + line;
          if (!previous.sources.includes(cell.ref)) previous.sources.push(cell.ref);
        } else previous = null;
        lastRow = cell.bottom;
      }
    }
    for (const item of drafts) {
      const same = section.items.find(i => i.number === item.number);
      if (same && compact(same.text) === compact(item.text)) {
        same.sources.push(...item.sources);
        continue;
      }
      if (same) {
        same.confidence = item.confidence = 'review';
        flag(result, 'rules', 'number', [...same.sources,...item.sources], '同一編號有不同條文，請選定內容。');
      }
      section.items.push(item);
    }
    const numbers = new Set(section.items.map(i => i.number));
    const maxNumber = Math.max(...numbers);
    section.missingNumbers = [];
    for (let n = 1; n < maxNumber; n++) if (!numbers.has(n)) section.missingNumbers.push(n);
    if (section.missingNumbers.length) flag(result, 'rules', 'missingNumbers', at.ref,
      '原表缺第 ' + section.missingNumbers.join('、') + ' 條，保留原編號，請核對。');
    return at;
  }

  function describeArea(raw) {
    const lines = raw.trim().split(/\r?\n/).map(v => v.trim()).filter(Boolean);
    const title = lines.join(' ').replace(/\s+/g, ' ');
    const count = /(?:\+\s*)?(\d+)$/.exec(title);
    const withoutCount = count ? title.slice(0, count.index).trim() : title;
    const task = /(?:\s+|(?=掃地|拖地))((?:掃地|拖地).*)$/.exec(withoutCount);
    let name = withoutCount, content = withoutCount;
    if (task) {
      name = withoutCount.slice(0, task.index).trim() || withoutCount;
      content = task[1];
    } else if (lines.length > 1) {
      name = lines[0];
      content = lines.slice(1).join('、');
    }
    return {name, content, raw: raw.trim(), printedCount: count ? Number(count[1]) : null};
  }

  function cleaningSection(result, anchor, sheet) {
    if (!anchor) return;
    const section = result.cleaning;
    const headingCells = [];
    for (const c of sheet.cells.filter(c => c.row === anchor.row && c.col > anchor.col)) {
      if ((numberedLines(c) && !/^\d+、\d+樓/.test(c.text)) || Object.values(labels).some(re => re.test(compact(c.text))) ||
          /^(?:日期|姓名|店長[：:]|秘書[：:])/.test(compact(c.text))) break;
      headingCells.push(c);
    }
    const stop = sheet.cells.find(c => c.row > anchor.row &&
      (/^(?:店長|秘書)[：:]$/.test(compact(c.text)) || Object.values(labels).some(re => re.test(compact(c.text)))));
    const lastRow = stop ? stop.row - 1 : Math.max(anchor.bottom, sheet.cells[sheet.cells.length - 1].row);
    for (const [index, heading] of headingCells.entries()) {
      const area = {...describeArea(heading.text), assignees: [], notes: [], source: heading.ref, confidence: 'high'};
      // Merge boundaries take precedence. For a simple unmerged template, stop at the next header.
      const right = heading.right > heading.col ? heading.right : (headingCells[index+1]?.col ?? heading.col+1) - 1;
      const cells = sheet.cells.filter(c => c.row > heading.bottom && c.row <= lastRow && c.col >= heading.col && c.col <= right);
      const occupantsByColumn = new Map();
      for (const c of cells) {
        for (const value of c.text.split(/\r?\n/).map(v => v.trim()).filter(Boolean)) {
          if (notePattern.test(value)) {
            const occupants = occupantsByColumn.get(c.col) || [];
            if (occupants.length === 1) {
              const person = occupants[0];
              person.note = person.note ? person.note + '、' + value : value;
              person.noteSource = c.ref;
            } else {
              area.notes.push({text: value, source: c.ref});
              area.confidence = 'review';
              flag(result, 'cleaning', 'assignees.note', c.ref, '位置附註無法唯一對應到人，請核對。');
            }
            continue;
          }
          const occupants = [];
          for (const name of value.split(/[、，,／/]+/u).map(t => t.trim()).filter(Boolean)) {
            if (!namePattern.test(name)) {
              area.notes.push({text: name, source: c.ref});
              area.confidence = 'review';
              flag(result, 'cleaning', 'assignees', c.ref, '這格含非姓名文字，請確認分工或附註。');
              continue;
            }
            const person = {name, note: null, source: c.ref, confidence: 'high'};
            area.assignees.push(person);
            occupants.push(person);
          }
          if (occupants.length) occupantsByColumn.set(c.col, [...(occupantsByColumn.get(c.col) || []), ...occupants]);
        }
      }
      if (!area.assignees.length || (area.printedCount !== null && area.printedCount !== area.assignees.length)) {
        area.confidence = 'review';
        const reason = area.assignees.length ? '標題尾數 ' + area.printedCount + '，實填 ' +
          area.assignees.length + ' 人；請確認尾數含義與分工。' : '只有區域標題，未讀到負責人。';
        flag(result, 'cleaning', 'assignees', heading.ref, reason);
      }
      section.items.push(area);
    }
  }

  function rosterTitle(sheet) {
    const dateHeader = sheet.cells.find(c => compact(c.text) === '日期');
    const sectionHeader = sheet.cells.find(c => Object.values(labels).some(pattern => pattern.test(compact(c.text))));
    if (!dateHeader && !sectionHeader) return null;
    const firstHeaderRow = Math.min(dateHeader?.row ?? Infinity, sectionHeader?.row ?? Infinity);
    // The store, month and schedule title must belong to the same printed heading.
    // A note mentioning the branch, or the worksheet tab's name, cannot establish scope.
    const titlePattern = /^(?:【([^】]+)】|\[([^\]]+)\]|(農十六美家店))(?:民國)?(\d{2,4})年(1[0-2]|0?[1-9])月(?:份)?(?:的)?(?:輪值|排班|值班|班表)/u;
    const titles = [];
    for (const cell of sheet.cells) {
      if (cell.row > firstHeaderRow) break;
      const m = titlePattern.exec(compact(cell.text));
      if (!m) continue;
      const year = Number(m[4]) + (m[4].length < 4 ? 1911 : 0);
      titles.push({branch: m[1] || m[2] || m[3], month: year + '-' + pad(m[5]), source: cell.ref});
    }
    return titles.length === 1 && titles[0].branch === store ? titles[0] : null;
  }

  function parseSheet(sheet, title) {
    const result = {version: 1, store, sheet: sheet.name, month: title.month, monthSource: title.source, review: []};
    const anchors = {};
    for (const [key, pattern] of Object.entries(labels)) {
      anchors[key] = sheet.cells.find(c => pattern.test(compact(c.text)));
      result[key] = getSection(anchors[key]);
    }
    result.rules.missingNumbers = [];
    const calendar = dateMap(sheet, result.month, result);
    const days = calendar.days;
    const rightEdge = calendar.rightEdge ?? Math.min(
      ...[anchors.notices?.col, ...sheet.cells.filter(c => compact(c.text) === '值班總計').map(c => c.col)]
        .filter(n => n !== undefined).map(n => n - 1));
    for (const key of ['events','birthdays','rotations'])
      dailySection(result, key, anchors[key], sheet, days, rightEdge);
    if (anchors.rotations) result.rotations.sourceLabel = anchors.rotations.text;
    const firstRule = ruleSection(result, anchors.rules, sheet, anchors.notices);
    noticesSection(result, anchors.notices, sheet,
      firstRule && firstRule.col === anchors.notices?.col ? firstRule : null);
    cleaningSection(result, anchors.cleaning, sheet);
    for (const key of Object.keys(labels)) {
      const sec = result[key];
      if (sec.status === 'missing') {
        flag(result, key, 'section', null, '找不到本區塊，請保留原資料。');
      } else if (sec.status === 'empty' && sec.items.length) sec.status = 'ok';
    }
    return result;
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

  const storeGroups = ['events', 'birthdays', 'rotations', 'notices', 'rules', 'cleaning'];

  function storeNotices(section, prior = {}) {
    const times = section.hours.length ? section.hours : section.summaryHours;
    const hours = times.map(({weekdays, shift, start, end}) => ({
      weekdays: weekdays.length ? weekdays : [1, 2, 3, 4, 5, 6, 7], shift, start, end
    }));
    // A partial sheet can specify just Sunday PM. Keep every previously
    // published weekday/shift for which this source supplied no time.
    const covered = new Set(hours.flatMap(h => h.weekdays.map(d => d + h.shift)));
    for (const old of prior.hours || []) {
      const weekdays = old.weekdays.filter(d => !covered.has(d + old.shift));
      if (weekdays.length) hours.push({...old, weekdays});
    }
    const notes = section.items.filter(item => item.kind === 'note').map(item => item.raw);
    return {
      leaveDays: section.leaveDays ?? prior.leaveDays ?? null,
      avoidWeekdays: (section.avoidWeekdays.length ? section.avoidWeekdays : prior.avoidWeekdays || []).slice(),
      hours, notes: notes.length ? notes : (prior.notes || []).slice()
    };
  }

  function storeSame(key, left, right) {
    if (key === 'rules' && Array.isArray(left) && Array.isArray(right)) {
      const signature = rows => rows.map(rule => rule.number + '.' + compact(rule.text));
      return JSON.stringify(signature(left)) === JSON.stringify(signature(right));
    }
    if (key === 'cleaning') {
      const normalized = area => area && {...area, assignees: (area.assignees || []).map(p => ({...p, note:p.note || null}))};
      left = normalized(left); right = normalized(right);
    }
    // Compare data fields independently of the order in which JSON object keys arrived.
    const sorted = value => Array.isArray(value) ? value.map(sorted) :
      value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(k => [k, sorted(value[k])])) : value;
    return JSON.stringify(sorted(left)) === JSON.stringify(sorted(right));
  }

  function storeDraft(extra, state, month) {
    const current = {...state.storeOps?.[month]}, known = new Set(state.rosterNames || []);
    // 可提醒狀態只用於畫面；匯入只比對、送出原區域欄位。
    if (current.cleaning) current.cleaning = current.cleaning.map(({canRemind, ...area}) => area);
    const rows = [], provided = new Set();
    const draft = {rows, provided, current, rev: state.storeMonthRevisions?.[month] ?? current.rev ?? 0, month};
    if (!extra || extra.month !== month) return draft;
    for (const key of storeGroups) {
      const sec = extra[key];
      if (sec.status === 'missing') continue;
      provided.add(key);
      if (!sec.items.length) continue;
      function add(value, raw, source, issues, prior, refs, names = []) {
        const unresolved = [...new Set(names.filter(n => n && !known.has(n)))];
        const same = prior !== undefined && storeSame(key, value, prior);
        if (unresolved.length && !same) issues.push('這些稱呼對不到名單：' + unresolved.join('、'));
        if (prior !== undefined && !same) issues.push('與目前資料不同，請核對後採用。');
        rows.push({key, raw, source, issues: same ? [] : issues, refs, prior, original: value, value,
          names: unresolved, decision: same ? 'same' : issues.length ? 'review' : 'use'});
      }
      function issuesFor(item) {
        const refs = [item.source, ...(item.assignees || []).flatMap(p => [p.source, p.noteSource]),
          ...(item.notes || []).map(n => n.source)];
        return [...new Set(extra.review.filter(r => r.group === key && [r.source].flat().some(s => refs.includes(s))).map(r => r.reason))];
      }
      if (key === 'notices' || key === 'rules') {
        const value = key === 'rules' ? sec.items.map(({number, text}) => ({number, text})) : storeNotices(sec, current.notices);
        const approvedRules = key === 'rules' && Object.values(state.storeOps || {}).some(m => storeSame(key, value, m.rules));
        const issues = approvedRules ? [] : extra.review.filter(r => r.group === key).map(r => r.reason);
        const raw = sec.items.map(i => key === 'rules' ? i.number + '. ' + i.text : i.raw).join('\n');
        const source = [...new Set(sec.items.flatMap(i => i.sources || [i.source]))].join('、');
        const prior = current[key];
        add(value, raw, source, issues, prior && (key === 'rules' ? prior.length : Object.keys(prior).length) ? prior : undefined, []);
        continue;
      }
      const existing = current[key] || [];
      // 舊區換欄時由唯一名稱配對。新區不能沿用舊區的提醒編號。
      const areaIds = new Set(key === 'cleaning' ? existing.map(area => area.id) : []);
      for (const item of sec.items) {
        const {date, name, source} = item;
        let prior, value, refs = [], names = [], raw = item.raw || name;
        const issues = issuesFor(item);
        if (key === 'events') {
          value = {date, name, color: item.color, starred: item.starred};
          const event = (state.events || []).find(e => e.date === date && e.name === name && e.rosterMonth === month);
          if (event) prior = {date, name, color: event.color || 'default', starred: !!event.starred};
        } else if (key === 'cleaning') {
          const matches = existing.filter(a => a.name === name);
          const repeated = sec.items.filter(a => a.name === name).length > 1;
          if (matches.length === 1 && !repeated) {
            prior = matches[0]; refs = [existing.indexOf(prior)];
          } else if (matches.length > 1 || repeated) {
            issues.push('有同名區域，請確認新區的名稱或略過。');
          }
          const base = 'area-' + source.toLowerCase();
          let id = prior?.id || base;
          if (!prior) {
            for (let i = 2; areaIds.has(id); i++) id = base + '-' + i;
            if (id !== base) issues.push('原欄位已屬於另一區。採用會新增區域，原區與其提醒都保留；改名請用公布欄的清潔編輯。');
          }
          areaIds.add(id);
          value = {id, name, content: item.content,
            assignees: item.assignees.map(p => ({name: p.name, note: p.note || null}))};
          names = value.assignees.map(p => p.name);
          raw += '\n' + item.assignees.map(p => p.name + (p.note ? '｜' + p.note : '')).concat(item.notes.map(n => n.text)).join('\n');
        } else {
          value = {date, name}; names = [name];
          let index = existing.findIndex(p => p.date === date && p.name === name);
          if (index < 0 && key === 'rotations' && existing.filter(p => p.date === date).length === 1 &&
            sec.items.filter(p => p.date === date).length === 1) index = existing.findIndex(p => p.date === date);
          if (index >= 0) { prior = existing[index]; refs = [index]; }
        }
        add(value, raw, source, issues, prior, refs, names);
      }
    }
    return draft;
  }

  function storePatch(draft) {
    const groups = {};
    for (const key of storeGroups) {
      const rows = draft.rows.filter(r => r.key === key && r.decision === 'use' && !storeSame(key, r.value, r.prior));
      if (!rows.length) continue;
      if (key === 'rules' || key === 'notices') groups[key] = rows[0].value;
      else if (key === 'events') groups.events = [...new Map(rows.map(r => [r.value.date + '|' + r.value.name, r.value])).values()];
      else {
        const values = (draft.current[key] || []).slice();
        for (const r of rows) {
          if (r.refs.length) values[r.refs[0]] = r.value;
          else if (!values.some(v => storeSame(key, v, r.value))) values.push(r.value);
        }
        groups[key] = values;
      }
    }
    return Object.keys(groups).length ? {rev: draft.rev, groups} : null;
  }

  // Editors use the paper's own numbered lines and weekday/time notation.
  function editStoreText(key, text, prior) {
    const lines = text.trim().split(/\r?\n/).map(t => t.trim()).filter(Boolean);
    if (!lines.length) throw Error('請填入內容，或略過這筆。');
    if (key === 'rules') {
      const rules = [];
      for (const line of lines) {
        const match = rulePattern.exec(line);
        if (match) {
          const number = Number(match[1]);
          if (number < 1 || rules.some(r => r.number === number)) throw Error('請確認每個原編號只出現一次。');
          rules.push({number, text: match[2]});
        } else if (rules.length) rules[rules.length - 1].text += '\n' + line;
        else throw Error('請在第一條前填上編號，例如「1.」。');
      }
      return rules;
    }
    const anchor = {col: 1, row: 1, ref: 'A1', text: '注意事項'};
    const result = {notices: getSection(anchor), review: []};
    noticesSection(result, anchor, {cells: [anchor, ...lines.map((line, i) => ({col: 1, row: i + 2, ref: 'A' + (i + 2), text: line}))]}, null);
    if (result.notices.hours.some(h => h.confidence === 'review')) throw Error('請核對時段的星期、早晚班與起訖。');
    if (result.notices.leaveDays !== null && result.notices.leaveDays > 31) throw Error('排休天數請填 0 到 31。');
    return storeNotices(result.notices, prior);
  }

  return {readWorkbook, pasteRows, detectMonth, parse, preview, storeGroups, storeDraft, storePatch, editStoreText};
})();
if (typeof module !== 'undefined') module.exports = RosterImport;
