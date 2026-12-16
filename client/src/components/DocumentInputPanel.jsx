import { useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  FileText,
  FileUp,
  Layers,
  Loader2,
  Search,
  Trash2,
  Type,
} from 'lucide-react';
import { documentsApi } from '../services/api';
import { validateTextUploadForm, validateUploadFile } from '../utils/validation';

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * Left-column input and document library panel:
 * lets users upload PDF/TXT/MD files or paste text, then select documents for Q&A.
 */
export default function DocumentInputPanel({
  documents,
  loadingDocs,
  docsError,
  onRetryDocs,
  searchQuery,
  onSearchChange,
  selectedDocumentIds,
  onToggleDocument,
  onClearSelection,
  onDocumentUploaded,
  onDocumentDeleted,
}) {
  const fileInputRef = useRef(null);
  const [mode, setMode] = useState('file'); // 'file' | 'text'
  const [selectedFile, setSelectedFile] = useState(null);
  const [fileTitle, setFileTitle] = useState('');
  const [textForm, setTextForm] = useState({ title: '', text: '' });
  const [formErrors, setFormErrors] = useState({});
  const [uploadError, setUploadError] = useState('');
  const [uploadSuccess, setUploadSuccess] = useState('');
  const [uploading, setUploading] = useState(false);
  const [deletingId, setDeletingId] = useState(null);

  const handleFileChange = (e) => {
    const file = e.target.files?.[0] || null;
    setSelectedFile(file);
    setUploadError('');
    setUploadSuccess('');
    setFormErrors({});
  };

  const handleFileSubmit = async (e) => {
    e.preventDefault();
    const fileError = validateUploadFile(selectedFile);
    if (fileError) {
      setFormErrors({ file: fileError });
      return;
    }

    setUploading(true);
    setUploadError('');
    setUploadSuccess('');
    setFormErrors({});
    try {
      const res = await documentsApi.uploadFile({
        file: selectedFile,
        title: fileTitle,
      });
      const doc = res?.data?.document;
      setSelectedFile(null);
      setFileTitle('');
      if (fileInputRef.current) fileInputRef.current.value = '';
      if (doc) {
        setUploadSuccess(
          `Indexed "${doc.title}" (${doc.pageCount} page${doc.pageCount === 1 ? '' : 's'}, ${doc.chunkCount} chunks).`
        );
        onDocumentUploaded(doc);
      }
    } catch (err) {
      setUploadError(err.message || 'Failed to upload and index document.');
    } finally {
      setUploading(false);
    }
  };

  const handleTextSubmit = async (e) => {
    e.preventDefault();
    const errors = validateTextUploadForm(textForm);
    if (Object.keys(errors).length > 0) {
      setFormErrors(errors);
      return;
    }

    setUploading(true);
    setUploadError('');
    setUploadSuccess('');
    setFormErrors({});
    try {
      const res = await documentsApi.uploadText({
        title: textForm.title,
        text: textForm.text,
      });
      const doc = res?.data?.document;
      setTextForm({ title: '', text: '' });
      if (doc) {
        setUploadSuccess(
          `Indexed "${doc.title}" (${doc.chunkCount} chunk${doc.chunkCount === 1 ? '' : 's'}).`
        );
        onDocumentUploaded(doc);
      }
    } catch (err) {
      setUploadError(err.message || 'Failed to index pasted text.');
    } finally {
      setUploading(false);
    }
  };

  const handleDelete = async (documentId) => {
    setDeletingId(documentId);
    setUploadError('');
    try {
      await documentsApi.remove(documentId);
      onDocumentDeleted(documentId);
    } catch (err) {
      setUploadError(err.message || 'Could not delete document.');
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <aside className="panel" aria-label="Document input and library">
      <div className="panel-header">
        <div>
          <h2 className="panel-title">1. Document Input</h2>
          <p className="panel-subtitle">Upload a PDF/text file or paste notes to index.</p>
        </div>
      </div>

      <div className="segmented-tabs" role="tablist" aria-label="Document upload method">
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'file'}
          className={`segmented-tab${mode === 'file' ? ' active' : ''}`}
          onClick={() => {
            setMode('file');
            setFormErrors({});
            setUploadError('');
          }}
        >
          <FileUp size={15} aria-hidden="true" />
          <span>Upload File</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'text'}
          className={`segmented-tab${mode === 'text' ? ' active' : ''}`}
          onClick={() => {
            setMode('text');
            setFormErrors({});
            setUploadError('');
          }}
        >
          <Type size={15} aria-hidden="true" />
          <span>Paste Text</span>
        </button>
      </div>

      {uploadError && (
        <div className="alert alert-error" role="alert">
          <AlertCircle size={17} className="alert-icon" aria-hidden="true" />
          <span>{uploadError}</span>
        </div>
      )}

      {uploadSuccess && (
        <div className="alert alert-success" role="status">
          <CheckCircle2 size={17} className="alert-icon" aria-hidden="true" />
          <span>{uploadSuccess}</span>
        </div>
      )}

      {mode === 'file' ? (
        <form className="form-stack-compact" onSubmit={handleFileSubmit} noValidate>
          <div className="field">
            <label htmlFor="doc-file-input" className="field-label">
              Choose File (.pdf, .txt, .md)
            </label>
            <label
              htmlFor="doc-file-input"
              className={`dropzone${formErrors.file ? ' dropzone-error' : ''}`}
            >
              <FileUp size={22} className="dropzone-icon" aria-hidden="true" />
              <span className="dropzone-title">
                {selectedFile ? selectedFile.name : 'Select a PDF, TXT, or Markdown file'}
              </span>
              <span className="dropzone-meta">
                {selectedFile
                  ? `${formatBytes(selectedFile.size)} · Ready to index`
                  : 'Max 10 MB · Clean page-indexed extraction'}
              </span>
              <input
                ref={fileInputRef}
                id="doc-file-input"
                type="file"
                accept=".pdf,.txt,.md,application/pdf,text/plain,text/markdown"
                onChange={handleFileChange}
                disabled={uploading}
                className="sr-only"
              />
            </label>
            {formErrors.file && <span className="field-error">{formErrors.file}</span>}
          </div>

          <div className="field">
            <label htmlFor="doc-file-title" className="field-label">
              Custom Title <span className="optional-tag">(optional)</span>
            </label>
            <input
              id="doc-file-title"
              type="text"
              className="input"
              placeholder="e.g. Distributed Systems Lecture Notes"
              value={fileTitle}
              onChange={(e) => setFileTitle(e.target.value)}
              disabled={uploading}
              maxLength={160}
            />
          </div>

          <button type="submit" className="btn btn-primary btn-full" disabled={uploading}>
            {uploading ? (
              <>
                <Loader2 size={17} className="spin" aria-hidden="true" />
                <span>Parsing &amp; Indexing…</span>
              </>
            ) : (
              <>
                <FileUp size={17} aria-hidden="true" />
                <span>Upload &amp; Index Document</span>
              </>
            )}
          </button>
        </form>
      ) : (
        <form className="form-stack-compact" onSubmit={handleTextSubmit} noValidate>
          <div className="field">
            <label htmlFor="doc-text-title" className="field-label">
              Document Title <span className="optional-tag">(optional)</span>
            </label>
            <input
              id="doc-text-title"
              type="text"
              className={`input${formErrors.title ? ' input-error' : ''}`}
              placeholder="e.g. API Rate Limit Policy"
              value={textForm.title}
              onChange={(e) => {
                setTextForm((prev) => ({ ...prev, title: e.target.value }));
                if (formErrors.title) setFormErrors((prev) => ({ ...prev, title: '' }));
              }}
              disabled={uploading}
              maxLength={160}
            />
            {formErrors.title && <span className="field-error">{formErrors.title}</span>}
          </div>

          <div className="field">
            <label htmlFor="doc-text-body" className="field-label">
              Document Content
            </label>
            <textarea
              id="doc-text-body"
              rows={5}
              className={`textarea${formErrors.text ? ' input-error' : ''}`}
              placeholder="Paste your article, study notes, or policy text here (at least 20 characters)..."
              value={textForm.text}
              onChange={(e) => {
                setTextForm((prev) => ({ ...prev, text: e.target.value }));
                if (formErrors.text) setFormErrors((prev) => ({ ...prev, text: '' }));
              }}
              disabled={uploading}
            />
            {formErrors.text && <span className="field-error">{formErrors.text}</span>}
          </div>

          <button type="submit" className="btn btn-primary btn-full" disabled={uploading}>
            {uploading ? (
              <>
                <Loader2 size={17} className="spin" aria-hidden="true" />
                <span>Chunking &amp; Indexing…</span>
              </>
            ) : (
              <>
                <Layers size={17} aria-hidden="true" />
                <span>Index Pasted Text</span>
              </>
            )}
          </button>
        </form>
      )}

      <div className="library-section">
        <div className="library-header">
          <h3 className="library-title">
            Indexed Library <span className="count-badge">{documents.length}</span>
          </h3>
          {selectedDocumentIds.length > 0 && (
            <button type="button" className="btn-link" onClick={onClearSelection}>
              Use all ({selectedDocumentIds.length} selected)
            </button>
          )}
        </div>

        <div className="input-wrap">
          <span className="input-icon" aria-hidden="true">
            <Search size={15} />
          </span>
          <input
            type="search"
            className="input input-sm has-left-icon"
            placeholder="Filter your documents…"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
            aria-label="Filter indexed documents"
          />
        </div>

        {docsError && (
          <div className="alert alert-error" role="alert">
            <AlertCircle size={16} className="alert-icon" aria-hidden="true" />
            <div className="alert-body">
              <span>{docsError}</span>
              {typeof onRetryDocs === 'function' && (
                <button type="button" className="btn-link" onClick={onRetryDocs}>
                  Retry loading documents
                </button>
              )}
            </div>
          </div>
        )}

        {loadingDocs ? (
          <div className="empty-inline">
            <Loader2 size={18} className="spin" aria-hidden="true" />
            <span>Loading your documents…</span>
          </div>
        ) : documents.length === 0 ? (
          <div className="empty-inline">
            <FileText size={18} aria-hidden="true" />
            <span>
              {searchQuery
                ? 'No documents match your filter.'
                : 'No documents indexed yet. Upload one above to begin.'}
            </span>
          </div>
        ) : (
          <ul className="doc-list" aria-label="Indexed documents">
            {documents.map((doc) => {
              const isSelected = selectedDocumentIds.includes(doc.documentId);
              return (
                <li
                  key={doc.documentId}
                  className={`doc-card${isSelected ? ' doc-card--selected' : ''}`}
                >
                  <label className="doc-card-select">
                    <input
                      type="checkbox"
                      checked={isSelected}
                      onChange={() => onToggleDocument(doc.documentId)}
                      aria-label={`Select ${doc.title}`}
                    />
                    <div className="doc-card-body">
                      <span className="doc-card-title">{doc.title}</span>
                      <span className="doc-card-meta">
                        <span>{doc.pageCount}p</span>
                        <span>·</span>
                        <span>{doc.chunkCount} chunks</span>
                        <span>·</span>
                        <span className="mono">{doc.sourceType || 'text'}</span>
                      </span>
                    </div>
                  </label>
                  <button
                    type="button"
                    className="btn-icon-danger"
                    onClick={() => handleDelete(doc.documentId)}
                    disabled={deletingId === doc.documentId}
                    aria-label={`Delete ${doc.title}`}
                    title="Delete document"
                  >
                    {deletingId === doc.documentId ? (
                      <Loader2 size={15} className="spin" aria-hidden="true" />
                    ) : (
                      <Trash2 size={15} aria-hidden="true" />
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </aside>
  );
}
