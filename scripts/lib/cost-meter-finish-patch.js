import {createHash} from 'node:crypto';

export const COST_METER_FINISH_PATCH=Object.freeze({
  marker:'thinkstar-cost-meter-durable-finish-v1',
  version:'1.9.72',
  file:'lib/billion-context-billing.js',
  before_sha256:'7c5a6d1a2fd9cf3efa437bd2f55c0b3346a8441148ebff67dfab57ce4173138d',
  after_sha256:'f0ce05cddc3266796f348a1cadcbde14c7bcd4caf8688c866bdae9617079dd07',
});
const sha=value=>createHash('sha256').update(value).digest('hex');
const oldFinish=String.raw`        async finish(usage) {
          await refreshPeer()
          if (usage) current.reported = usageOnly(usage)
          if (status.detected && !status.connected && !current.probeUnavailable && current.groups.length === 0 && current.reported) notice('bridge_missing')
          // The original proxy can finish persistence after ending the HTTP body.
          // Leave time for that completion receipt before choosing host fallback.
          const deadline = Date.now() + 1500
          for (const groupId of current.groups) {
            let receipt
            do {
              try { receipt = readBillionJson(join(root, 'groups', groupId + '.status.json')) } catch {}
              if (receipt?.complete || Date.now() >= deadline) break
              await new Promise(resolve => setTimeout(resolve, 25))
            } while (!stopped)
            current.policies[groupId] = receipt?.complete && !receipt.failed ? 'full' : usage ? 'fallback' : 'partial'
            if (current.policies[groupId] !== 'full') status.uncovered++
          }
          current.covered = current.lastAck === true && current.policies[current.lastGroup] !== 'fallback'
          current.hostEligible = current.covered
          current.finishedAt = Date.now()
          let saved = true
          try {
            if (current.covered) applyCoverage(current, await billionCoverage(ledger.path, current, files))
            save(current)
          } catch {
            saved = false; current.covered = false; current.lastAck = false
            delete current.coverage; current.hostSuppressed = false; current.hostEligible = false
            // A later host event must not resurrect full proxy import after host fallback billing.
            for (const groupId of current.groups) current.policies[groupId] = 'fallback'
            status.uncovered++
          }
          await ingest()
          if (!saved) status.failed = true
          return current.covered || saved && current.hostSuppressed === true
        },`;
const newFinish=String.raw`        async finish(usage) {
          // thinkstar-cost-meter-durable-finish-v1: finish owns this stream, not historical backfill.
          void refreshPeer()
          if (usage) current.reported = usageOnly(usage)
          if (status.detected && !status.connected && !current.probeUnavailable && current.groups.length === 0 && current.reported) notice('bridge_missing')
          if (current.groups.length === 0) {
            // No proxy attempt exists: preserve ordinary native host billing, including input-only usage.
            current.finishedAt = Date.now()
            return false
          }
          // Preserve the existing bounded proxy-completion receipt check and its fallback policies.
          const deadline = Date.now() + 1500
          for (const groupId of current.groups) {
            let receipt
            do {
              try { receipt = readBillionJson(join(root, 'groups', groupId + '.status.json')) } catch {}
              if (receipt?.complete || Date.now() >= deadline) break
              await new Promise(resolve => setTimeout(resolve, 25))
            } while (!stopped)
            current.policies[groupId] = receipt?.complete && !receipt.failed ? 'full' : usage ? 'fallback' : 'partial'
            if (current.policies[groupId] !== 'full') status.uncovered++
          }
          current.covered = current.lastAck === true && current.policies[current.lastGroup] !== 'fallback'
          // The durable host sample covers fallback when no authoritative proxy usage exists.
          current.hostEligible = current.covered || validUsage(current.reported)
          current.finishedAt = Date.now()
          try { save(current) } catch { status.failed = true }
          const persisted = current.persisted
          if (persisted?.finished === true && persisted.streamId === current.streamId
            && persisted.hostEligible === current.hostEligible
            && usageSignature(persisted.reported) === usageSignature(current.reported)) {
            // Atomic stream metadata is the handoff. Startup/the existing timer retries ingest;
            // original stream/call meter IDs settle totals and cursors together exactly once.
            // Do not also invoke the wrapper's ordinary host account path while this receipt exists.
            return true
          }
          current.covered = false; current.lastAck = false
          delete current.coverage; current.hostSuppressed = false; current.hostEligible = false
          // No durable handoff: preserve native fallback, never later import these proxy attempts too.
          for (const groupId of current.groups) current.policies[groupId] = 'fallback'
          status.failed = true; status.uncovered++
          return false
        },`;

function once(source,before,after){
  if(source.split(before).length!==2)throw Error('Cost-meter finish patch anchor is not unique');
  return source.replace(before,after);
}

/** Exact public-program transformation. No host state, provider calls or filesystem writes. */
export function patchCostMeterFinish(source,{version,file=COST_METER_FINISH_PATCH.file}={}){
  if(version!==COST_METER_FINISH_PATCH.version)throw Error('Unsupported cost-meter finish version');
  if(file!==COST_METER_FINISH_PATCH.file)throw Error('Unsupported cost-meter finish file');
  if(typeof source!=='string')throw Error('Cost-meter finish source must be UTF-8 text');
  const before=sha(source);
  if(before===COST_METER_FINISH_PATCH.after_sha256)return {source,receipt:{...COST_METER_FINISH_PATCH,input_sha256:before,unchanged:true}};
  if(before!==COST_METER_FINISH_PATCH.before_sha256)throw Error('Unrecognized cost-meter finish source hash');
  let next=once(source,'    if (pending) { rerun = true; return pending.then(() => rerun ? ingest() : undefined) }',
    '    if (pending) return pending // Timer overlap joins one pass; only internal file races request a rerun.');
  next=once(next,oldFinish,newFinish);
  const after=sha(next);
  if(after!==COST_METER_FINISH_PATCH.after_sha256)throw Error('Patched cost-meter finish source hash mismatch: '+after);
  return {source:next,receipt:{...COST_METER_FINISH_PATCH,input_sha256:before,unchanged:false}};
}

export function costMeterFinishTransforms(){
  return [{area:'cost-meter',path:COST_METER_FINISH_PATCH.file,
    transform:(source,options)=>patchCostMeterFinish(source,{...options,file:COST_METER_FINISH_PATCH.file}).source}];
}
