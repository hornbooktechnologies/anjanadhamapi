const express = require('express');
const Joi = require('joi');
const service = require('./donors.service');
const asyncHandler = require('../../utils/asyncHandler');
const { successResponse } = require('../../utils/response');
const validate = require('../../middlewares/validate.middleware');
const auth = require('../../middlewares/auth.middleware');
const permission = require('../../middlewares/permission.middleware');
const router = express.Router();
const date = Joi.string().pattern(/^\d{4}-\d{2}-\d{2}$/).custom((value, helpers) => {
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0,10) !== value ? helpers.error('any.invalid') : value;
});
const amount = Joi.number().positive().max(999999999999.99).precision(2).required();
const schema = Joi.object({
  name: Joi.string().trim().max(255).required(),
  location: Joi.string().trim().max(255).allow('', null).default(''),
  native_place: Joi.string().trim().max(255).allow('', null).optional(),
  amount,
  initiative: Joi.string().trim().max(255).allow('', null).default(''),
  contribution_date: date.allow('', null).default(null),
  photo_url: Joi.string().max(2048).pattern(/^(\/uploads?\/|https?:\/\/|\/images\/)/).allow('', null).default(''),
  photo_alt: Joi.string().trim().max(255).allow('', null).default(''),
  photo_crop: Joi.object({
    x: Joi.number().integer().min(0).required(), y: Joi.number().integer().min(0).required(),
    width: Joi.number().integer().positive().required(), height: Joi.number().integer().positive().required(),
    imageWidth: Joi.number().integer().positive().max(4096).required(), imageHeight: Joi.number().integer().positive().max(4096).required(),
  }).custom((value, helpers) => value.x + value.width > value.imageWidth || value.y + value.height > value.imageHeight ? helpers.error('any.invalid') : value).allow(null).optional(),
  status: Joi.string().valid('active', 'inactive').default('active'),
  translations: Joi.object({ hi: Joi.object().pattern(Joi.string().valid('name','location','native_place','initiative','photo_alt'), Joi.string().allow('',null)), gu: Joi.object().pattern(Joi.string().valid('name','location','native_place','initiative','photo_alt'), Joi.string().allow('',null)) }).optional(),
});
const donorIds = Joi.array().items(Joi.number().integer().positive().max(2147483647).required()).unique().min(1).required();
const featuredOrderSchema = Joi.object({ donorIds, previousIds: donorIds });
const amountOrderSchema = Joi.object({ amount, donorIds: donorIds.min(2), previousIds: donorIds.min(2) });

router.get('/', asyncHandler(async (req,res) => successResponse(res, 'Donors fetched', await service.getDonors({ ...req.query, status: 'active', hideIneligiblePhotos: true }))));
router.use(auth);
router.get('/manage', permission('donors.view'), asyncHandler(async (req,res) => successResponse(res, 'Donors fetched', await service.getDonors(req.query))));
router.put('/featured-order', permission('donors.update'), validate(featuredOrderSchema), asyncHandler(async (req, res) => {
  const order = await service.reorderFeaturedDonors(req.body);
  return successResponse(res, 'Top donor order saved', order);
}));
router.put('/amount-order', permission('donors.update'), validate(amountOrderSchema), asyncHandler(async (req, res) => {
  const order = await service.reorderDonorsByAmount(req.body);
  return successResponse(res, 'Donor order saved', order);
}));
router.get('/:id', permission('donors.view'), asyncHandler(async (req,res) => successResponse(res, 'Donor fetched', await service.getDonorDetails(req.params.id, req.query.lang))));
router.post('/', permission('donors.create'), validate(schema), asyncHandler(async (req,res) => successResponse(res, 'Donor created', await service.saveDonor(null, req.body), 201)));
router.put('/:id', permission('donors.update'), validate(schema), asyncHandler(async (req,res) => successResponse(res, 'Donor updated', await service.saveDonor(req.params.id, req.body))));
router.delete('/:id', permission('donors.delete'), asyncHandler(async (req,res) => { await service.removeDonor(req.params.id); return successResponse(res, 'Donor deleted'); }));
module.exports = router;
