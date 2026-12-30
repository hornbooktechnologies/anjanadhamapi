const { errorResponse } = require("../utils/response");

const GENERIC_MESSAGE = "Something went wrong. Please try again later.";

module.exports = (err, req, res, next) => {
  // Joi validation errors
  if (err.name === "ValidationError") {
    return errorResponse(res, "Validation failed", err.details || err.message, 400);
  }

  // Errors raised deliberately for the client
  if (err.isOperational) {
    return errorResponse(res, err.message, { message: err.message }, err.statusCode || 500);
  }

  // Upload limits, such as a file that is too large
  if (err.name === "MulterError") {
    const statusCode = err.code === "LIMIT_FILE_SIZE" ? 413 : 400;
    return errorResponse(res, err.message, { message: err.message }, statusCode);
  }

  // Client mistakes that Express marks as safe to show, such as malformed JSON
  if (err.expose === true && err.statusCode >= 400 && err.statusCode < 500) {
    return errorResponse(res, err.message, { message: err.message }, err.statusCode);
  }

  // Anything else is internal: keep the details in the server log only, in every
  // environment, so a wrong NODE_ENV cannot expose them.
  console.error("Unhandled request error:", req.method, req.path, err.code || "", err.stack || err);
  return errorResponse(res, GENERIC_MESSAGE, { message: GENERIC_MESSAGE }, 500);
};
