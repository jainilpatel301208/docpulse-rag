import multer from 'multer';
import { MAX_FILE_SIZE_BYTES } from '../services/documentParserService.js';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_FILE_SIZE_BYTES,
    files: 1,
  },
});

const singleDocumentUpload = upload.single('file');

/**
 * Parses optional multipart/form-data file uploads under the `file` field,
 * passing JSON requests straight through and normalizing Multer errors into
 * clean 400/413 JSON responses.
 */
export function handleDocumentUpload(req, res, next) {
  if (!req.is('multipart/form-data')) {
    return next();
  }

  return singleDocumentUpload(req, res, (err) => {
    if (!err) {
      return next();
    }

    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({
          success: false,
          code: 'FILE_TOO_LARGE',
          message: `File exceeds the maximum allowed size of ${MAX_FILE_SIZE_BYTES / (1024 * 1024)} MB.`,
        });
      }
      if (err.code === 'LIMIT_FIELD_VALUE') {
        return res.status(413).json({
          success: false,
          code: 'INPUT_TOO_LARGE',
          message: 'Form text field exceeds the maximum allowed size.',
        });
      }
      if (err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE') {
        return res.status(400).json({
          success: false,
          code: 'INVALID_UPLOAD_FIELD',
          message: 'Upload a single file using the "file" form field.',
        });
      }
      return res.status(400).json({
        success: false,
        code: 'UPLOAD_ERROR',
        message: err.message || 'Invalid multipart upload.',
      });
    }

    if (/multipart|boundary|unexpected end of form/i.test(err.message || '')) {
      return res.status(400).json({
        success: false,
        code: 'INVALID_MULTIPART_BODY',
        message: 'Malformed multipart/form-data request.',
      });
    }

    return next(err);
  });
}
