import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import http from 'http';
import {
  cleanExtractedText,
  DocumentParseError,
  extractTextFromPdfBuffer,
  hasPdfMagicHeader,
  isLikelyBinaryBuffer,
  MAX_FILE_SIZE_BYTES,
  MAX_TEXT_LENGTH,
  parseDocumentFile,
  parsePlainTextInput,
  resolveDocumentTitle,
} from '../services/documentParserService.js';
import { app } from '../server.js';

let server;
let baseUrl;

/**
 * Builds a minimal valid multi-page PDF buffer in memory for deterministic testing.
 * Pass empty string entries in `pageTexts` to produce blank pages with no text operators.
 */
function buildTestPdfBuffer(pageTexts = ['Hello from DocPulse page one.'], { encrypted = false } = {}) {
  const objects = [];
  const pageObjectIds = [];

  // Reserve 1 = Catalog, 2 = Pages, 3 = Font
  objects.push(null); // 1
  objects.push(null); // 2
  objects.push('3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n');

  let nextObjId = 4;
  for (const rawText of pageTexts) {
    const pageObjId = nextObjId++;
    const contentObjId = nextObjId++;
    pageObjectIds.push(pageObjId);

    const escaped = String(rawText)
      .replace(/\\/g, '\\\\')
      .replace(/\(/g, '\\(')
      .replace(/\)/g, '\\)');
    const stream = rawText ? `BT\n/F1 12 Tf\n72 720 Td\n(${escaped}) Tj\nET` : '';

    objects.push(
      `${pageObjId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${contentObjId} 0 R /Resources << /Font << /F1 3 0 R >> >> >>\nendobj\n`
    );
    objects.push(
      `${contentObjId} 0 obj\n<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream\nendobj\n`
    );
  }

  let encryptObjId = null;
  if (encrypted) {
    encryptObjId = nextObjId++;
    objects.push(
      `${encryptObjId} 0 obj\n<< /Filter /Standard /V 1 /R 2 /O <0123456789ABCDEF0123456789ABCDEF> /U <0123456789ABCDEF0123456789ABCDEF> /P -4 >>\nendobj\n`
    );
  }

  objects[0] = '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n';
  objects[1] = `2 0 obj\n<< /Type /Pages /Kids [${pageObjectIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageObjectIds.length} >>\nendobj\n`;

  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'latin1'));
    pdf += obj;
  }

  const xrefOffset = Buffer.byteLength(pdf, 'latin1');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i += 1) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }

  const encryptRef = encryptObjId ? ` /Encrypt ${encryptObjId} 0 R` : '';
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R${encryptRef} >>\nstartxref\n${xrefOffset}\n%%EOF\n`;

  return Buffer.from(pdf, 'latin1');
}

before(async () => {
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  baseUrl = `http://127.0.0.1:${port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

test('cleanExtractedText strips BOM, control chars, soft hyphens, and excessive whitespace', () => {
  const messy = '\uFEFF  Hello\u00AD\u00A0World!\t\t \r\n\r\n\r\nLine\x00\x07 two   here.  \r\n';
  assert.equal(cleanExtractedText(messy), 'Hello World!\n\nLine two here.');
  assert.equal(cleanExtractedText(null), '');
  assert.equal(cleanExtractedText('   \n\t  '), '');
});

test('hasPdfMagicHeader, isLikelyBinaryBuffer, and resolveDocumentTitle validate metadata safely', () => {
  assert.equal(hasPdfMagicHeader(Buffer.from('%PDF-1.7\n...')), true);
  assert.equal(hasPdfMagicHeader(Buffer.from('not a pdf')), false);
  assert.equal(hasPdfMagicHeader(Buffer.alloc(0)), false);

  assert.equal(isLikelyBinaryBuffer(Buffer.from('Plain UTF-8 text\n')), false);
  assert.equal(isLikelyBinaryBuffer(Buffer.from([0x41, 0x00, 0x42])), true);

  assert.equal(
    resolveDocumentTitle({ originalFilename: '/tmp/system_design_notes.pdf' }),
    'system design notes'
  );
  assert.equal(
    resolveDocumentTitle({ rawTitle: '  Custom Title  ', originalFilename: 'ignored.pdf' }),
    'Custom Title'
  );
  assert.throws(
    () => resolveDocumentTitle({ rawTitle: 123 }),
    (err) => err instanceof DocumentParseError && err.code === 'INVALID_TITLE'
  );
});

test('parsePlainTextInput validates bounds and returns normalized page payload', () => {
  const result = parsePlainTextInput({
    title: '  Week 3 Study Notes  ',
    text: '\uFEFF  DocPulse extracts clean text\r\nfor grounded RAG retrieval and citations.  ',
  });

  assert.equal(result.title, 'Week 3 Study Notes');
  assert.equal(result.sourceType, 'text');
  assert.equal(result.pageCount, 1);
  assert.equal(result.cleanedText, 'DocPulse extracts clean text\nfor grounded RAG retrieval and citations.');
  assert.equal(result.pages[0].pageNumber, 1);
  assert.ok(result.wordCount >= 9);

  assert.throws(
    () => parsePlainTextInput({ text: 'Too short' }),
    (err) => err instanceof DocumentParseError && err.statusCode === 400 && err.code === 'TEXT_TOO_SHORT'
  );
  assert.throws(
    () => parsePlainTextInput({ text: 'a'.repeat(MAX_TEXT_LENGTH + 1) }),
    (err) => err instanceof DocumentParseError && err.statusCode === 413 && err.code === 'TEXT_TOO_LONG'
  );
});

test('extractTextFromPdfBuffer extracts multi-page text and rejects blank, encrypted, or corrupted PDFs', async () => {
  const pdfBuffer = buildTestPdfBuffer([
    'Page one covers document ingestion and cleaning.',
    'Page two covers chunking and cosine similarity retrieval.',
  ]);

  const parsed = await extractTextFromPdfBuffer(pdfBuffer);
  assert.equal(parsed.sourceType, 'pdf');
  assert.equal(parsed.pageCount, 2);
  assert.equal(parsed.pages.length, 2);
  assert.equal(parsed.pages[0].pageNumber, 1);
  assert.match(parsed.pages[0].text, /document ingestion/i);
  assert.equal(parsed.pages[1].pageNumber, 2);
  assert.match(parsed.pages[1].text, /cosine similarity/i);

  const blankPdf = buildTestPdfBuffer(['']);
  await assert.rejects(
    () => extractTextFromPdfBuffer(blankPdf),
    (err) => err instanceof DocumentParseError && err.statusCode === 422 && err.code === 'EMPTY_EXTRACTED_TEXT'
  );

  const encryptedPdf = buildTestPdfBuffer(['Secret page content'], { encrypted: true });
  await assert.rejects(
    () => extractTextFromPdfBuffer(encryptedPdf),
    (err) => err instanceof DocumentParseError && err.statusCode === 422 && err.code === 'ENCRYPTED_PDF'
  );

  await assert.rejects(
    () => extractTextFromPdfBuffer(Buffer.from('%PDF-1.4\ncorrupted-xref-and-body')),
    (err) => err instanceof DocumentParseError && err.statusCode === 422 && err.code === 'CORRUPTED_PDF'
  );

  await assert.rejects(
    () => extractTextFromPdfBuffer(Buffer.from('Plain text pretending to be PDF')),
    (err) => err instanceof DocumentParseError && err.statusCode === 400 && err.code === 'INVALID_PDF_HEADER'
  );
});

test('parseDocumentFile rejects empty, oversized, binary, and unsupported files', async () => {
  await assert.rejects(
    () =>
      parseDocumentFile({
        originalname: 'empty.pdf',
        mimetype: 'application/pdf',
        size: 0,
        buffer: Buffer.alloc(0),
      }),
    (err) => err instanceof DocumentParseError && err.statusCode === 400 && err.code === 'EMPTY_FILE'
  );

  await assert.rejects(
    () =>
      parseDocumentFile({
        originalname: 'photo.png',
        mimetype: 'image/png',
        size: 120,
        buffer: Buffer.from('fake-png-bytes-1234567890'),
      }),
    (err) => err instanceof DocumentParseError && err.statusCode === 400 && err.code === 'UNSUPPORTED_FILE_TYPE'
  );

  await assert.rejects(
    () =>
      parseDocumentFile({
        originalname: 'binary.txt',
        mimetype: 'text/plain',
        size: 30,
        buffer: Buffer.from([0x48, 0x65, 0x6c, 0x00, 0x6f, ...Array(25).fill(0x41)]),
      }),
    (err) => err instanceof DocumentParseError && err.statusCode === 422 && err.code === 'BINARY_FILE_NOT_TEXT'
  );
});

test('POST /api/ai/documents/parse handles JSON text input end-to-end', async () => {
  const largeText = `${'Grounded RAG keeps citations verifiable. '.repeat(2000)}End.`;
  const res = await fetch(`${baseUrl}/api/ai/documents/parse`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      title: '  RAG Architecture Notes  ',
      text: `\uFEFF${largeText}\r\n`,
    }),
  });

  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.success, true);
  assert.equal(body.data.title, 'RAG Architecture Notes');
  assert.equal(body.data.sourceType, 'text');
  assert.equal(body.data.pageCount, 1);
  assert.ok(body.data.charCount > 70000);
  assert.ok(!body.data.cleanedText.includes('\uFEFF'));
  assert.ok(!body.data.cleanedText.includes('\r'));
});

test('POST /api/ai/documents/parse extracts cleaned text from uploaded PDF and .md files', async () => {
  // 1. Multi-page PDF upload
  const pdfBuffer = buildTestPdfBuffer([
    'Chapter 1: DocPulse backend uses Express and MongoDB.',
    'Chapter 2: Track B adds Document Q&A with strict citations.',
  ]);
  const pdfForm = new FormData();
  pdfForm.append('file', new Blob([pdfBuffer], { type: 'application/pdf' }), 'docpulse_guide.pdf');

  const pdfRes = await fetch(`${baseUrl}/api/ai/documents/parse`, {
    method: 'POST',
    body: pdfForm,
  });
  assert.equal(pdfRes.status, 200);
  const pdfBody = await pdfRes.json();
  assert.equal(pdfBody.success, true);
  assert.equal(pdfBody.data.sourceType, 'pdf');
  assert.equal(pdfBody.data.title, 'docpulse guide');
  assert.equal(pdfBody.data.pageCount, 2);
  assert.equal(pdfBody.data.pages.length, 2);
  assert.match(pdfBody.data.cleanedText, /Express and MongoDB/);
  assert.match(pdfBody.data.cleanedText, /strict citations/);

  // 2. Markdown file upload with explicit title override
  const mdContent = '# Notes\r\n\r\n\r\n   Cleaned   markdown   text for ingestion testing.  ';
  const mdForm = new FormData();
  mdForm.append('title', 'Markdown Study Guide');
  mdForm.append('file', new Blob([mdContent], { type: 'text/markdown' }), 'notes.md');

  const mdRes = await fetch(`${baseUrl}/api/ai/documents/parse`, {
    method: 'POST',
    body: mdForm,
  });
  assert.equal(mdRes.status, 200);
  const mdBody = await mdRes.json();
  assert.equal(mdBody.data.title, 'Markdown Study Guide');
  assert.equal(mdBody.data.sourceType, 'text');
  assert.equal(mdBody.data.cleanedText, '# Notes\n\nCleaned markdown text for ingestion testing.');
});

test('POST /api/ai/documents/parse rejects empty, oversized, fake, corrupted, and ambiguous inputs', async () => {
  // 1. Missing both file and text
  const missingRes = await fetch(`${baseUrl}/api/ai/documents/parse`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({}),
  });
  assert.equal(missingRes.status, 400);
  assert.equal((await missingRes.json()).code, 'MISSING_INPUT');

  // 2. Both file and text provided
  const bothForm = new FormData();
  bothForm.append('text', 'Some plain text input exceeding twenty characters.');
  bothForm.append('file', new Blob(['File plain text input exceeding twenty characters.'], { type: 'text/plain' }), 'a.txt');
  const bothRes = await fetch(`${baseUrl}/api/ai/documents/parse`, {
    method: 'POST',
    body: bothForm,
  });
  assert.equal(bothRes.status, 400);
  assert.equal((await bothRes.json()).code, 'AMBIGUOUS_INPUT');

  // 3. Zero-byte empty file
  const emptyForm = new FormData();
  emptyForm.append('file', new Blob([], { type: 'application/pdf' }), 'empty.pdf');
  const emptyRes = await fetch(`${baseUrl}/api/ai/documents/parse`, {
    method: 'POST',
    body: emptyForm,
  });
  assert.equal(emptyRes.status, 400);
  assert.equal((await emptyRes.json()).code, 'EMPTY_FILE');

  // 4. Unexpected upload field name
  const wrongFieldForm = new FormData();
  wrongFieldForm.append('document', new Blob(['Valid plain text exceeding twenty characters.'], { type: 'text/plain' }), 'doc.txt');
  const wrongFieldRes = await fetch(`${baseUrl}/api/ai/documents/parse`, {
    method: 'POST',
    body: wrongFieldForm,
  });
  assert.equal(wrongFieldRes.status, 400);
  assert.equal((await wrongFieldRes.json()).code, 'INVALID_UPLOAD_FIELD');

  // 5. File exceeding 5 MB limit
  const hugeBuffer = Buffer.alloc(MAX_FILE_SIZE_BYTES + 1024, 0x41);
  const hugeForm = new FormData();
  hugeForm.append('file', new Blob([hugeBuffer], { type: 'text/plain' }), 'huge.txt');
  const hugeRes = await fetch(`${baseUrl}/api/ai/documents/parse`, {
    method: 'POST',
    body: hugeForm,
  });
  assert.equal(hugeRes.status, 413);
  assert.equal((await hugeRes.json()).code, 'FILE_TOO_LARGE');

  // 6. Corrupted PDF file
  const badPdfForm = new FormData();
  badPdfForm.append('file', new Blob(['%PDF-1.4\nbroken-stream-data'], { type: 'application/pdf' }), 'broken.pdf');
  const badPdfRes = await fetch(`${baseUrl}/api/ai/documents/parse`, {
    method: 'POST',
    body: badPdfForm,
  });
  assert.equal(badPdfRes.status, 422);
  assert.equal((await badPdfRes.json()).code, 'CORRUPTED_PDF');

  // 7. Malformed multipart header without boundary
  const badMultipartRes = await fetch(`${baseUrl}/api/ai/documents/parse`, {
    method: 'POST',
    headers: {
      'Content-Type': 'multipart/form-data',
    },
    body: 'not-a-valid-multipart-body',
  });
  assert.equal(badMultipartRes.status, 400);
  assert.equal((await badMultipartRes.json()).code, 'INVALID_MULTIPART_BODY');
});
