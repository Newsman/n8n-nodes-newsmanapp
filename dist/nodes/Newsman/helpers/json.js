"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.parseJson = parseJson;
exports.parseEmailList = parseEmailList;
const n8n_workflow_1 = require("n8n-workflow");
function parseJson(value, fieldName, node) {
    if (value === null || value === undefined)
        return null;
    if (typeof value === 'object')
        return value;
    const trimmed = String(value)?.trim();
    if (!trimmed)
        return null;
    try {
        return JSON.parse(trimmed);
    }
    catch (error) {
        throw new n8n_workflow_1.NodeOperationError(node, `Invalid JSON for '${fieldName}'. ${error.message}`);
    }
}
/** Accepts "a@x.com, b@y.com", JSON array string, or string[]. */
function parseEmailList(value, fieldName, node) {
    if (Array.isArray(value)) {
        return value.map((v) => String(v).trim()).filter(Boolean);
    }
    const trimmed = String(value ?? '').trim();
    if (!trimmed) {
        throw new n8n_workflow_1.NodeOperationError(node, `${fieldName} is required (one or more email addresses)`);
    }
    if (trimmed.startsWith('[')) {
        const parsed = parseJson(trimmed, fieldName, node);
        if (!Array.isArray(parsed) || parsed.length < 1) {
            throw new n8n_workflow_1.NodeOperationError(node, `${fieldName} must be a non-empty email array`);
        }
        return parsed.map((v) => String(v).trim()).filter(Boolean);
    }
    return trimmed
        .split(/[,;\s]+/)
        .map((v) => v.trim())
        .filter(Boolean);
}
