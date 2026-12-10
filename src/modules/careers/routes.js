const express = require('express');
const Joi = require('joi');
const multer = require('multer');
const rateLimit = require('express-rate-limit');
const auth = require('../../middlewares/auth.middleware');
const permission = require('../../middlewares/permission.middleware');
const validate = require('../../middlewares/validate.middleware');
const AppError = require('../../utils/AppError');
const asyncHandler = require('../../utils/asyncHandler');
const { successResponse } = require('../../utils/response');
const service = require('./service');

const router = express.Router();
const intId = Joi.number().integer().positive().max(4294967295);
const idParams = validate(Joi.object({ id: intId.required() }), 'params');
const optionalText = max => Joi.string().trim().max(max).allow('').default('');
const positionSchema = Joi.object({
  title: Joi.string().trim().max(160).required(),
  department: optionalText(120),
  type: optionalText(80),
  location: optionalText(160),
  experience: optionalText(120),
  summary: Joi.string().trim().max(6000).required(),
  status: Joi.string().valid('draft', 'open', 'closed').required(),
});
const applicationSchema = Joi.object({
  full_name: Joi.string().trim().max(120).required(),
  email: Joi.string().trim().max(254).email({ tlds: { allow: false } }).required(),
  phone: Joi.string().trim().max(30).pattern(/^\+?(?:[ .()-]*\d){7,15}[ .()-]*$/).required(),
  description: Joi.string().trim().max(4000).required(),
});
const maxDocumentBytes = 2 * 1024 * 1024;
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: maxDocumentBytes + 1, files: 1, fields: 4, fieldSize: 16000, parts: 6 },
}).single('document');
const applicationLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  limit: 120,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  validate: { xForwardedForHeader: false },
  handler: (req, res, next) => next(new AppError('Too many applications. Please try again shortly.', 429)),
});

function readDocument(req, res, next) {
  if (!req.is('multipart/form-data')) return next(new AppError('Attach a PDF document.', 415));
  upload(req, res, error => {
    if (error?.code === 'LIMIT_FILE_SIZE' || req.file?.size > maxDocumentBytes) {
      return next(new AppError('The document must be 2 MB or smaller.', 413));
    }
    if (!error) return next();
    next(new AppError('Upload one PDF with the application details.', 400));
  });
}

function isPdf(buffer) {
  return buffer?.length >= 16 &&
    /^%PDF-[12]\.\d(?:\r|\n)/.test(buffer.subarray(0, 12).toString('latin1')) &&
    /%%EOF[\x00\t\n\f\r ]*$/.test(buffer.subarray(-1024).toString('latin1'));
}

router.get('/positions', asyncHandler(async (req, res) => {
  successResponse(res, 'Open positions', await service.listPositions(true));
}));

router.post('/positions/:id/applications', applicationLimiter, idParams, readDocument, validate(applicationSchema),
  asyncHandler(async (req, res) => {
    const document = req.file?.buffer;
    if (!isPdf(document)) throw new AppError('Attach a valid PDF document.', 415);
    const applicationId = await service.submitApplication(req.params.id, req.body, document);
    successResponse(res, 'Application received', { id: applicationId }, 201);
  }));

router.use('/admin', auth, (req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  next();
});
router.get('/admin/positions', permission('careers.positions.view'), asyncHandler(async (req, res) => {
  successResponse(res, 'Positions', await service.listPositions());
}));
router.post('/admin/positions', permission('careers.positions.manage'), validate(positionSchema),
  asyncHandler(async (req, res) => {
    const id = await service.savePosition(null, req.body);
    successResponse(res, 'Position created', { id }, 201);
  }));
router.put('/admin/positions/:id', permission('careers.positions.manage'), idParams, validate(positionSchema),
  asyncHandler(async (req, res) => {
    const id = await service.savePosition(req.params.id, req.body);
    successResponse(res, 'Position updated', { id });
  }));

router.get('/admin/applications', permission('careers.applications.view'),
  validate(Joi.object({ position_id: intId, before: intId }), 'query'),
  asyncHandler(async (req, res) => {
    successResponse(res, 'Applications', await service.listApplications(req.query));
  }));
router.patch('/admin/applications/:id', permission('careers.applications.update'), idParams,
  validate(Joi.object({ status: Joi.string().valid('new', 'reviewed', 'contacted').required() })),
  asyncHandler(async (req, res) => {
    successResponse(res, 'Application updated', await service.updateApplicationStatus(req.params.id, req.body.status));
  }));
router.get('/admin/applications/:id/document', permission('careers.applications.view'), idParams,
  asyncHandler(async (req, res) => {
    const document = await service.getDocument(req.params.id);
    res.set('X-Content-Type-Options', 'nosniff');
    res.attachment(`application-${req.params.id}.pdf`);
    res.type('application/octet-stream').send(document);
  }));

router.use((error, req, res, next) => {
  if (error.isOperational && error.statusCode < 500) return next(error);
  console.error('Careers service error:', error.code || error.name);
  next(new AppError('The Careers service is temporarily unavailable.', 503));
});

module.exports = router;
