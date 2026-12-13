// Receiver-side ledger, not a GitHub listener. Call only after authenticating the
// event, rechecking the private mailbox and verifying the pinned source and delivery.
// Store the DB under a private persistent directory, never in a repo or mailbox.
import { DatabaseSync } from 'node:sqlite';
import { DOT_SESSION_MODEL, DOT_SESSION_EFFORT, normalizeSessionRequest, normalizeSessionReceipt, validSessionJobId } from './dot-git-session.mjs';

const SHA = /^[0-9a-f]{40}$/;
const WORKER_ID = /^[A-Za-z0-9._~-]{1,256}$/;
const REPO = /^vancuong2703\/[a-z0-9._-]{1,100}$/i;
const REF = /^[A-Za-z0-9._/-]{1,120}$/;
const READ_MODES = new Set(['ui','tests','code-review','security','ask']);
const blocked = reason => ({ status:'blocked', reason });

export function createDotGitSessionRouter(file, { speed = 'fast', now = Date.now, maxIdleMs = 7 * 86400_000 } = {}) {
  if (!['fast','standard'].includes(speed) || !Number.isSafeInteger(maxIdleMs) || maxIdleMs <= 0) throw Error('Invalid routing settings.');
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA busy_timeout = 4000;
    CREATE TABLE IF NOT EXISTS chains (
      mailbox TEXT NOT NULL, root TEXT NOT NULL, scope TEXT NOT NULL,
      worker TEXT, speed TEXT NOT NULL, active TEXT, tip TEXT, updated INTEGER NOT NULL,
      closed INTEGER DEFAULT 0, PRIMARY KEY(mailbox, root)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS unique_session_worker ON chains(worker) WHERE worker IS NOT NULL;
    CREATE TABLE IF NOT EXISTS jobs (
      mailbox TEXT NOT NULL, id TEXT NOT NULL, root TEXT NOT NULL,
      signature TEXT NOT NULL, status TEXT NOT NULL, PRIMARY KEY(mailbox, id)
    );
  `);
  const statement = sql => db.prepare(sql);
  const readJob = statement('SELECT * FROM jobs WHERE mailbox=? AND id=?');
  const readChain = statement('SELECT * FROM chains WHERE mailbox=? AND root=?');
  const insertChain = statement('INSERT INTO chains (mailbox,root,scope,speed,active,updated) VALUES (?,?,?,?,?,?)');
  const insertJob = statement("INSERT INTO jobs VALUES (?,?,?,?,'claimed')");
  const updateActive = statement('UPDATE chains SET active=?, updated=? WHERE mailbox=? AND root=?');
  const readWorker = statement('SELECT root, mailbox FROM chains WHERE worker=?');
  const bind = statement('UPDATE chains SET worker=? WHERE mailbox=? AND root=?');
  const completeChain = statement('UPDATE chains SET worker=?, tip=?, active=NULL, updated=? WHERE mailbox=? AND root=?');
  const closeChain = statement('UPDATE chains SET closed=1, active=NULL, updated=? WHERE mailbox=? AND root=?');
  const updateJob = statement('UPDATE jobs SET status=? WHERE mailbox=? AND id=?');
  const transaction = fn => {
    db.exec('BEGIN IMMEDIATE');
    try { const value = fn(); db.exec('COMMIT'); return value; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  };
  const model = DOT_SESSION_MODEL, effort = DOT_SESSION_EFFORT;

  function claim(request) {
    const { job_id:id, head_sha:mailbox, source_repo:repo, source_head_sha:sha,
      source_pr:pr, source_ref:ref, mode, delivery, allow_main_push } = request ?? {};
    const session = normalizeSessionRequest(request?.session);
    const prOK = Number.isSafeInteger(pr) && pr > 0 && pr <= 2147483647;
    const refOK = typeof ref === 'string' && REF.test(ref) && !ref.includes('..') &&
      !ref.includes('//') && !ref.startsWith('/') && !ref.endsWith('/');
    const deliveryOK = delivery === 'draft_pr' ? mode === 'implement' && allow_main_push === false :
      delivery === 'read_only' && READ_MODES.has(mode) && (allow_main_push === undefined || allow_main_push === false);
    if (!validSessionJobId(id) || !SHA.test(mailbox ?? '') || !SHA.test(sha ?? '') ||
        typeof repo !== 'string' || !REPO.test(repo) || repo.toLowerCase().endsWith('/dot-gpt-mailbox') ||
        !(prOK && ref === undefined || refOK && pr === undefined) || !deliveryOK ||
        !session || session.previous_job_id === id) return blocked('invalid-session');
    // The verified selector, not the hash, identifies scope. Re-verify each new
    // source HEAD before claiming, and pin that SHA for the actual worker turn.
    const scope = JSON.stringify([repo.toLowerCase(), prOK ? ['pr',pr] : ['ref',ref], delivery]);
    const signature = JSON.stringify([scope, sha, mode, session]);
    return transaction(() => {
      const existing = readJob.get(mailbox, id);
      if (existing) return existing.signature === signature ?
        { status:'duplicate', jobStatus:existing.status } : blocked('job-mismatch');
      if (session.intent === 'new') {
        insertChain.run(mailbox, id, scope, speed, id, now());
        insertJob.run(mailbox, id, id, signature);
        return { status:'claimed', action:'start', model, effort, speed };
      }
      const prior = readJob.get(mailbox, session.previous_job_id);
      if (!prior) return blocked('session-unavailable');
      const chain = readChain.get(mailbox, prior.root);
      if (!chain || chain.closed || now() - chain.updated >= maxIdleMs) return blocked('session-unavailable');
      if (chain.scope !== scope) return blocked('session-scope-changed');
      if (chain.active) return { status:'busy' }; // retry the same unclaimed job after the active turn
      if (prior.status !== 'done' || !chain.worker) return blocked('session-unavailable');
      if (chain.tip !== session.previous_job_id) return blocked('not-latest-job');
      updateActive.run(id, now(), mailbox, chain.root);
      insertJob.run(mailbox, id, chain.root, signature);
      return { status:'claimed', action:'resume', workerId:chain.worker, model, effort, speed:chain.speed };
    });
  }

  function bindWorker({ jobId, headSha, workerId } = {}) {
    if (typeof workerId !== 'string' || !WORKER_ID.test(workerId)) return false;
    return transaction(() => {
      const job = readJob.get(headSha, jobId);
      const c = job && readChain.get(headSha, job.root);
      if (!c || c.active !== jobId || job.status !== 'claimed') return false;
      if (c.worker) return c.worker === workerId;
      if (job.root !== jobId || readWorker.get(workerId)) return false;
      bind.run(workerId, headSha, job.root);
      return true;
    });
  }

  function finish({ jobId, headSha, worker } = {}) {
    return transaction(() => {
      const job = readJob.get(headSha, jobId);
      const c = job && readChain.get(headSha, job.root);
      if (!c || c.active !== jobId || job.status !== 'claimed') return blocked('not-claimed');
      const isStart = jobId === job.root;
      const receipt = normalizeSessionReceipt({
        model:worker?.model, effort:worker?.effort, speed:worker?.speed,
        disposition:isStart ? 'started' : 'resumed',
      }, { intent:isStart ? 'new' : 'resume' });
      if (!receipt || receipt.speed !== c.speed || typeof worker?.id !== 'string' ||
          !WORKER_ID.test(worker.id) || worker.id !== c.worker) {
        closeChain.run(now(), headSha, job.root);
        updateJob.run('blocked', headSha, jobId);
        return blocked('worker-unverified');
      }
      completeChain.run(worker.id, jobId, now(), headSha, job.root);
      updateJob.run('done', headSha, jobId);
      return { status:'done', session:receipt };
    });
  }

  // Use after a confirmed failure or ambiguous dispatch. Do not re-run unknown
  // writes or release a claim just from a timeout. This closes the whole chain.
  function abandon({ jobId, headSha } = {}) {
    return transaction(() => {
      const job = readJob.get(headSha, jobId);
      const c = job && readChain.get(headSha, job.root);
      if (!c || c.active !== jobId || job.status !== 'claimed') return blocked('not-claimed');
      closeChain.run(now(), headSha, job.root);
      updateJob.run('blocked', headSha, jobId);
      return blocked('session-unavailable');
    });
  }
  return { claim, bindWorker, finish, abandon, close:() => db.close() };
}

// Integrator seam for an authenticated receiver that owns its worker service.
// openWorker must allocate an empty worker (never run the job during open).
// lookupWorker must look up that exact worker without starting or steering it.
// runAuthorized runs one bounded turn using the receiver's existing safety,
// checkout, draft-only and result-validation policy. The router never executes
// commands or interprets task, context or source content.
export async function dispatchDotGitSessionJob(router, request, { openWorker, lookupWorker, runAuthorized }) {
  if (![openWorker, lookupWorker, runAuthorized].every(fn => typeof fn === 'function')) return blocked('worker-adapter-unavailable');
  const route = router.claim(request);
  if (route.status !== 'claimed') return route;
  const identity = { jobId:request.job_id, headSha:request.head_sha };
  const { model, effort, speed } = route;
  try {
    const worker = route.action === 'start'
      ? await openWorker({ model, effort, speed })
      : await lookupWorker(route.workerId);
    if (!worker || typeof worker.id !== 'string' || !WORKER_ID.test(worker.id) ||
        (route.action === 'resume' && worker.id !== route.workerId) ||
        worker.model !== model || worker.effort !== effort || worker.speed !== speed ||
        !router.bindWorker({ ...identity, workerId:worker.id })) {
      return router.abandon(identity);
    }
    const result = await runAuthorized(worker, request);
    if (result?.status !== 'done') {
      router.abandon(identity);
      return blocked('worker-turn-failed');
    }
    // Only trusted adapter telemetry for the executed turn may produce a receipt.
    const { worker:observed, ...payload } = result;
    const done = router.finish({ ...identity, worker:observed });
    return done.status === 'done' ? { ...done, result:payload } : done;
  } catch {
    // No exception details, thread identifiers, or prompt text go on the wire.
    router.abandon(identity);
    return blocked('worker-turn-failed');
  }
}
