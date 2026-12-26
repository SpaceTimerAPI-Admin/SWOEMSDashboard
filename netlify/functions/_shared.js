"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.sha256Hex = sha256Hex;
exports.randomToken = randomToken;
exports.json = json;
exports.badRequest = badRequest;
exports.unauthorized = unauthorized;
exports.serverError = serverError;
exports.getIp = getIp;
const crypto_1 = __importDefault(require("crypto"));
function sha256Hex(input) {
    return crypto_1.default.createHash("sha256").update(input).digest("hex");
}
function randomToken(bytes = 32) {
    return crypto_1.default.randomBytes(bytes).toString("base64url");
}
function json(body, statusCode = 200) {
    return {
        statusCode,
        headers: {
            "content-type": "application/json; charset=utf-8",
            "cache-control": "no-store",
        },
        body: JSON.stringify(body),
    };
}
function badRequest(message) {
    return json({ ok: false, error: message }, 400);
}
function unauthorized(message = "Unauthorized") {
    return json({ ok: false, error: message }, 401);
}
function serverError(message = "Server error") {
    return json({ ok: false, error: message }, 500);
}
function getIp(event) {
    const hdrs = event.headers || {};
    return (hdrs["x-nf-client-connection-ip"] ||
        hdrs["x-forwarded-for"] ||
        hdrs["client-ip"] ||
        null);
}
