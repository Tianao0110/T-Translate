// Builds a .docx package: paragraphs and tables as WordprocessingML, zipped
// with JSZip. What goes into it: exportDOCX in document-parser.js.

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG = 'http://schemas.openxmlformats.org/package/2006';
const PART = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
// One character XML 1.0 does not allow makes the whole file unreadable.
const NOT_XML = /[^\t\n\u{20}-\u{D7FF}\u{E000}-\u{FFFD}\u{10000}-\u{10FFFF}]/gu;

const xml = (text) => String(text ?? '')
  .replace(/\r\n?/g, '\n')
  .replace(NOT_XML, '')
  .replace(/[&<>"]/g, (c) => ESCAPES[c]);

// A character style is optional; line breaks and tabs are elements of their own.
export function run(text, style) {
  const body = xml(text).split(/([\n\t])/).map((part) => {
    if (part === '\n') return '<w:br/>';
    if (part === '\t') return '<w:tab/>';
    return part && `<w:t xml:space="preserve">${part}</w:t>`;
  }).join('');
  return `<w:r>${style ? `<w:rPr><w:rStyle w:val="${style}"/></w:rPr>` : ''}${body}</w:r>`;
}

export function paragraph(style, ...runs) {
  return `<w:p><w:pPr><w:pStyle w:val="${style}"/></w:pPr>${runs.join('')}</w:p>`;
}

// A row is a list of paragraph() strings, one per cell, or a single string for
// a cell across the whole table. The closing paragraph keeps the table apart
// from what follows and is required at the end of a document.
export function table(rows) {
  const width = rows.find(Array.isArray)?.length || 1;
  const cell = (body, span) =>
    `<w:tc><w:tcPr><w:tcW w:w="0" w:type="auto"/>${span > 1 ? `<w:gridSpan w:val="${span}"/>` : ''}</w:tcPr>${body}</w:tc>`;
  const grid = `<w:gridCol w:w="${Math.floor(PAGE_TEXT_WIDTH / width)}"/>`.repeat(width);
  const body = rows
    .map((row) => `<w:tr>${Array.isArray(row) ? row.map((body) => cell(body, 1)).join('') : cell(row, width)}</w:tr>`)
    .join('');
  return `<w:tbl><w:tblPr><w:tblStyle w:val="Grid"/><w:tblW w:w="0" w:type="auto"/></w:tblPr>`
    + `<w:tblGrid>${grid}</w:tblGrid>${body}</w:tbl>${paragraph('AfterTable')}`;
}

// A4 with 2 cm margins, in twentieths of a point.
const PAGE = { width: 11906, height: 16838, margin: 1134 };
const PAGE_TEXT_WIDTH = PAGE.width - 2 * PAGE.margin;

const spacing = (before, after) => `<w:spacing w:before="${before * 20}" w:after="${after * 20}"/>`;
const look = ({ size, color, bold }) =>
  `<w:rPr>${bold ? '<w:b/><w:bCs/>' : ''}${color ? `<w:color w:val="${color}"/>` : ''}${size ? `<w:sz w:val="${size * 2}"/><w:szCs w:val="${size * 2}"/>` : ''}</w:rPr>`;
const paragraphStyle = (id, name, pPr, rPr = {}) =>
  `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr>${pPr}</w:pPr>${look(rPr)}</w:style>`;
const headingStyle = (level, size) =>
  paragraphStyle(`Heading${level}`, `heading ${level}`, `<w:keepNext/>${spacing(12, 8)}<w:outlineLvl w:val="${level - 1}"/>`, { size, bold: true });

const FONT = 'Microsoft YaHei';
const EDGES = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']
  .map((edge) => `<w:${edge} w:val="single" w:sz="4" w:space="0" w:color="BBBBBB"/>`).join('');

const STYLES = `${XML}<w:styles ${W}>`
  + `<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="${FONT}" w:hAnsi="${FONT}" w:eastAsia="${FONT}" w:cs="${FONT}"/><w:color w:val="333333"/><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr></w:rPrDefault><w:pPrDefault/></w:docDefaults>`
  + '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>'
  + '<w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/><w:tblPr><w:tblCellMar><w:left w:w="108" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>'
  + paragraphStyle('Heading1', 'heading 1', `<w:keepNext/>${spacing(0, 8)}<w:jc w:val="center"/><w:outlineLvl w:val="0"/>`, { size: 22, bold: true, color: '1A1A1A' })
  + headingStyle(2, 18) + headingStyle(3, 14) + headingStyle(4, 12) + headingStyle(5, 12) + headingStyle(6, 12)
  + paragraphStyle('ExportInfo', 'Export Info', `<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="15" w:color="DDDDDD"/></w:pBdr>${spacing(0, 22)}<w:jc w:val="center"/>`, { size: 10, color: '666666' })
  + paragraphStyle('HeadingOriginal', 'Heading Original', spacing(0, 6), { size: 10, color: '666666' })
  + paragraphStyle('Original', 'Original', `<w:keepNext/>${spacing(12, 6)}`, { size: 11, color: '666666' })
  + paragraphStyle('Translation', 'Translation', spacing(0, 6), { color: '000000' })
  + paragraphStyle('Text', 'Text', spacing(0, 12))
  + paragraphStyle('Cell', 'Cell', spacing(0, 0), { size: 10.5 })
  + paragraphStyle('AfterTable', 'After Table', spacing(0, 0), { size: 6 })
  + '<w:style w:type="character" w:styleId="CellOriginal"><w:name w:val="Cell Original"/><w:rPr><w:color w:val="666666"/></w:rPr></w:style>'
  + `<w:style w:type="table" w:styleId="Grid"><w:name w:val="Table Grid"/><w:basedOn w:val="TableNormal"/><w:tblPr><w:tblBorders>${EDGES}</w:tblBorders><w:tblCellMar><w:top w:w="60" w:type="dxa"/><w:left w:w="120" w:type="dxa"/><w:bottom w:w="60" w:type="dxa"/><w:right w:w="120" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>`
  + '</w:styles>';

// Without a compatibility mode Word opens the file as a Word 2007 one.
const SETTINGS = `${XML}<w:settings ${W}><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>`;

const CONTENT_TYPES = `${XML}<Types xmlns="${PKG}/content-types">`
  + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
  + '<Default Extension="xml" ContentType="application/xml"/>'
  + `<Override PartName="/word/document.xml" ContentType="${PART}.document.main+xml"/>`
  + `<Override PartName="/word/styles.xml" ContentType="${PART}.styles+xml"/>`
  + `<Override PartName="/word/settings.xml" ContentType="${PART}.settings+xml"/>`
  + '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>'
  + '</Types>';

const ROOT_RELS = `${XML}<Relationships xmlns="${PKG}/relationships">`
  + `<Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/>`
  + `<Relationship Id="rId2" Type="${PKG}/relationships/metadata/core-properties" Target="docProps/core.xml"/>`
  + '</Relationships>';

const DOCUMENT_RELS = `${XML}<Relationships xmlns="${PKG}/relationships">`
  + `<Relationship Id="rId1" Type="${REL}/styles" Target="styles.xml"/>`
  + `<Relationship Id="rId2" Type="${REL}/settings" Target="settings.xml"/>`
  + '</Relationships>';

const coreProperties = (title, created) => `${XML}<cp:coreProperties xmlns:cp="${PKG}/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">`
  + `<dc:title>${xml(title)}</dc:title><dcterms:created xsi:type="dcterms:W3CDTF">${created.toISOString().slice(0, 19)}Z</dcterms:created></cp:coreProperties>`;

export async function packDocx(body, { title, created = new Date() }) {
  const JSZip = (await import('jszip')).default;
  const zip = new JSZip();
  const add = (name, content) => zip.file(name, content, { createFolders: false });
  add('[Content_Types].xml', CONTENT_TYPES);
  add('_rels/.rels', ROOT_RELS);
  add('docProps/core.xml', coreProperties(title, created));
  add('word/document.xml', `${XML}<w:document ${W}><w:body>${body}`
    + `<w:sectPr><w:pgSz w:w="${PAGE.width}" w:h="${PAGE.height}"/><w:pgMar w:top="${PAGE.margin}" w:right="${PAGE.margin}" w:bottom="${PAGE.margin}" w:left="${PAGE.margin}" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr>`
    + '</w:body></w:document>');
  add('word/_rels/document.xml.rels', DOCUMENT_RELS);
  add('word/styles.xml', STYLES);
  add('word/settings.xml', SETTINGS);
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}
