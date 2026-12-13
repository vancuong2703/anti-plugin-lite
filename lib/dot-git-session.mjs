// Wire model: a public-facing job ID is not a private worker/thread ID.
const UUID4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export const DOT_SESSION_MODEL = 'gpt-6.3-astra';
export const DOT_SESSION_EFFORT = 'xhigh';
export const validSessionJobId = value => typeof value === 'string' && UUID4.test(value);

function shape(value, keys) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key)));
}

// This is used on both ends; never accept a worker ID or instructions here.
export function normalizeSessionRequest(value) {
  if (shape(value, ['intent']) && value.intent === 'new') return { intent:'new' };
  if (shape(value, ['intent', 'previous_job_id']) && value.intent === 'resume' && validSessionJobId(value.previous_job_id)) {
    return { intent:'resume', previous_job_id:value.previous_job_id };
  }
  return null;
}

export function normalizeSessionReceipt(value, request) {
  if (!shape(value, ['disposition','model','effort','speed']) ||
      value.disposition !== (request?.intent === 'new' ? 'started' : request?.intent === 'resume' ? 'resumed' : null) ||
      value.model !== DOT_SESSION_MODEL || value.effort !== DOT_SESSION_EFFORT ||
      !['fast','standard'].includes(value.speed)) return null;
  return { disposition:value.disposition, model:value.model, effort:value.effort, speed:value.speed };
}
