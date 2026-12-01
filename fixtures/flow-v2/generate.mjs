#!/usr/bin/env node
/**
 * Git repo shaped like the Flow v2 mock:
 * webhook → enqueue by job name → job.execute → agent → changed function
 * with a new `if` branch → draft, plus the old branch.
 *
 * Usage: node fixtures/flow-v2/generate.mjs [dest]
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const dest = path.resolve(process.argv[2] || path.join(here, 'repo'));

const webhook = `import { receiveNotification } from '../services/receive.js';

/** Inbound email → Tripleseat lead */
export function notifications(req, res) {
  return receiveNotification(req, res);
}

const router = {};
router.post('/webhook-listeners/nylas/notifications', notifications);
`;

const receive = `import { enqueueProcessing } from './enqueue.js';

export function receiveNotification(req, res) {
  return enqueueProcessing(req.body || {});
}
`;

const enqueue = `export function enqueueProcessing(body) {
  enqueueJob('vendor-connected-account-message-process', body);
  return body;
}
`;

const job = `import { InquiryTriageAgent } from '../agents/agent.js';

export class VendorMessageJob {
  static jobName = 'vendor-connected-account-message-process';
  async execute(payload) {
    return InquiryTriageAgent.run(payload);
  }
}
`;

const reprocess = `import { freshFormInquiryFor } from '../lib/threadIngest.js';

export class ReprocessJob {
  static jobName = 'vendor-reprocess';
  async execute(payload) {
    return freshFormInquiryFor(payload.message || {}, payload);
  }
}
`;

const agentBase = `import { backfillThread } from '../lib/threadIngest.js';

export class InquiryTriageAgent {
  static async run(message) {
    return MessageClassifierAgent.process(message);
  }
}

export class MessageClassifierAgent {
  static async process(message) {
    const classifierVerdict = await openai.chat.completions.create({ model: 'gpt' });
    return placeFormSender(message, classifierVerdict);
  }
}

export function placeFormSender(message, classifierVerdict) {
  return findOrCreateCouple(message, classifierVerdict);
}

export function findOrCreateCouple(message, classifierVerdict) {
  return processInquiry(message, classifierVerdict);
}

export function processInquiry(message, classifierVerdict) {
  return backfillThread(message, classifierVerdict);
}
`;

const agentHead = `import { backfillThread } from '../lib/threadIngest.js';

export class InquiryTriageAgent {
  static async run(message) {
    message.triaged = true;
    return MessageClassifierAgent.process(message);
  }
}

export class MessageClassifierAgent {
  static async process(message) {
    const classifierVerdict = await openai.chat.completions.create({ model: 'gpt' });
    return placeFormSender(message, classifierVerdict);
  }
}

export function placeFormSender(message, classifierVerdict) {
  return findOrCreateCouple(message, classifierVerdict);
}

export function findOrCreateCouple(message, classifierVerdict) {
  return processInquiry(message, classifierVerdict);
}

export function processInquiry(message, classifierVerdict) {
  message.routed = true;
  return backfillThread(message, classifierVerdict);
}
`;

const address = `export function contactEmailFor(message) {
  const replyTo = message.replyTo || '';
  const from = message.from || '';
  const owner = message.ownerId || '';
  const channel = message.channel || '';
  return replyTo || from || owner || channel;
}

export function personOfSystemNotice(email) {
  const address = email || '';
  const owner = address.split('@')[0] || '';
  const channel = 'email';
  const source = 'system';
  return { address, owner, channel, source };
}
`;

const threadBase = `export function backfillThread(message, classifierVerdict) {
  return upsertThreadMessage(message, classifierVerdict);
}

export function upsertThreadMessage(message, classifierVerdict) {
  return freshFormInquiryFor(message, classifierVerdict);
}

export function freshFormInquiryFor(message, classifierVerdict) {
  if (!isInquiryWithoutEmail(message)) {
    return schedulerNewEventEmail(message);
  }
  return null;
}

function isInquiryWithoutEmail(message) {
  const email = message && message.email;
  const from = message && message.from;
  return !email && !from;
}

export function schedulerNewEventEmail(message) {
  const gate = message.subject || '';
  const matched = /^new event/.test(gate);
  return matched ? isNotCoupleMessage(message) : null;
}

/** flag false → system mail */
export function isNotCoupleMessage(message) {
  const sender = message.from || '';
  const owner = message.ownerId || '';
  if (sender && owner) return 'no_conversation';
  return 'no_conversation';
}
`;

const threadHead = `import { findOrCreateLead } from '../leads/lead.js';

export function backfillThread(message, classifierVerdict) {
  message.backfilled = true;
  return upsertThreadMessage(message, classifierVerdict);
}

export function upsertThreadMessage(message, classifierVerdict) {
  message.upserted = true;
  return freshFormInquiryFor(message, { classifierVerdict });
}

const InquiryMessageTypes = { inquiry: 'inquiry' };

export function freshFormInquiryFor(message, ctx) {
  const email = contactEmailFor(message);
  const person = personOfSystemNotice(email);
  message.isCouple = true;
  message.replyTo = email;
  const classifierVerdict = ctx && ctx.classifierVerdict;
  if (email) {
    const fresh = message.fresh || false;
    const formMatched = Boolean(person && person.form);
    return Boolean(fresh && (formMatched || classifierVerdict === InquiryMessageTypes.inquiry));
  }
  if (classifierVerdict === InquiryMessageTypes.inquiry) {
    return findOrCreateLead(message);
  }
  return null;
}

export function contactEmailFor(message) {
  const replyTo = message.replyTo || '';
  const from = message.from || '';
  const owner = message.ownerId || '';
  const channel = message.channel || '';
  return replyTo || from || owner || channel;
}

export function personOfSystemNotice(email) {
  const address = email || '';
  const owner = address.split('@')[0] || '';
  const channel = 'email';
  const source = 'system';
  return { address, owner, channel, source };
}

/** flag false → system mail */
export function isNotCoupleMessage(message) {
  const sender = message.from || '';
  const owner = message.ownerId || '';
  if (sender && owner) return 'no_conversation';
  return 'no_conversation';
}
`;

const lead = `export function findOrCreateLead(message) {
  return LeadCreatorService.create(message);
}

export class LeadCreatorService {
  static create(message) {
    return shouldDraftReply(message);
  }
}

export function shouldDraftReply(message) {
  if (!message.replyTo) return null;
  return isVenueFormNotice(message);
}

export function isVenueFormNotice(message) {
  if (message.isCouple) return ReplyRecipientService.defaultTo(message);
  return null;
}

export class ReplyRecipientService {
  static defaultTo(message) {
    const from = message.from || '';
    return draftEmail(message.replyTo || from);
  }
}

export function draftEmail(replyTo) {
  return { kind: 'email_draft', to: replyTo };
}

export function onLeadCreated() {
  return null;
}
`;

const chore = `import { upsertThreadMessage } from '../../src/lib/threadIngest.js';

/** APP-1978 couple repair */
export async function main() {
  const dryRun = true;
  if (dryRun) return upsertThreadMessage({ email: 'couple@example.com' }, 'inquiry');
  return null;
}
`;

const testInquiry = `import { freshFormInquiryFor } from './lib/threadIngest.js';

export function flagsInquiry() {
  return freshFormInquiryFor({ email: 'a@b.c' }, { classifierVerdict: 'inquiry' });
}
`;

const testDraft = `import { freshFormInquiryFor } from './lib/threadIngest.js';

export function draftsReply() {
  return freshFormInquiryFor({ email: 'c@d.e' }, { classifierVerdict: 'inquiry' });
}
`;

const noise = `export function noise() {
  return freshFormInquiryFor({}, {});
}
`;

const codeviz = `ignore:
  - "src/generated/**"
entries:
  - "src/jobs/*Job.js#execute"
topics:
  lead.created: src/leads/lead.js#onLeadCreated
`;

const baseFiles = {
  'src/routes/webhookListeners.js': webhook,
  'src/services/receive.js': receive,
  'src/services/enqueue.js': enqueue,
  'src/jobs/vendorMessageJob.js': job,
  'src/jobs/reprocessJob.js': reprocess,
  'src/agents/agent.js': agentBase,
  'src/lib/address.js': address,
  'src/lib/threadIngest.js': threadBase,
  'src/leads/lead.js': lead,
  'chores/2026-11-23-app-1978-form-address-repair/index.js': chore,
  'src/inquiry.test.js': testInquiry,
  'src/draft.test.js': testDraft,
  'src/generated/noise.js': noise,
  '.codeviz.yml': codeviz,
};

const headOnly = {
  'src/agents/agent.js': agentHead,
  'src/lib/threadIngest.js': threadHead,
};

function writeTree(files) {
  for (const [rel, text] of Object.entries(files)) {
    const abs = path.join(dest, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, text);
  }
}

function git(args) {
  execFileSync('git', args, { cwd: dest, stdio: 'inherit' });
}

fs.rmSync(dest, { recursive: true, force: true });
fs.mkdirSync(dest, { recursive: true });
writeTree(baseFiles);
git(['init', '-b', 'main']);
git(['config', 'user.email', 'flow-v2@example.com']);
git(['config', 'user.name', 'Flow V2']);
git(['add', '-A']);
git(['commit', '-m', 'base']);
git(['checkout', '-b', 'flow-v2']);
writeTree(headOnly);
fs.rmSync(path.join(dest, 'src/lib/address.js'));
git(['add', '-A']);
git(['commit', '-m', 'head']);
console.log(dest);
