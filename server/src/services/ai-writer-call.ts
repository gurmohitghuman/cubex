// One short call to the person's model for something Cubex writes once: an "Only run if" rule or a formula from
// plain words, an HTTP API column's request (AI Generate) or its fix (AI fix this). The same for all four:
//   - room (max_tokens): an AI column's (lib/constants-ai.ts aiMaxTokens), since a model that thinks first spends
//     tokens on that too, and at 400 to 2,000 it could use them all and send no reply. A model that OpenRouter's list
//     shows doesn't think needs room for the answer only, and gets that: OpenRouter refuses a call whose max_tokens
//     the account's credits don't cover, or that doesn't fit the model's window next to the prompt;
//   - one time limit for everything it does, a second try and the reading of a slow answer included, under the
//     app's own wait (client lib/constants.ts AI_HELPER_TIMEOUT_MS), so an answer that was paid for is shown;
//   - the temperature asked for where the model takes one (a 400 naming it sends the call again without it, as a
//     run's rows do).
import { APIConnectionTimeoutError } from 'openai';
import { getOpenRouterClient } from './openrouter';
import { refusesTemperature } from './ai-model-call';
import type { RunFail } from './run-shared';
import { actorSpendRefusal } from './token-spend';
import { recordOneCall } from './usage-calls';
import { modelList } from '../lib/ai-model-check';
import { modelTakesTemperature, modelThinksFirst } from '../lib/openrouter';
import { redactSecrets } from '../lib/redact';
import { usageOf } from '../lib/responses-adapter';
import { AI_HELPER_LIMIT_MS, aiMaxTokens } from '../lib/constants-ai';

export type WriterClient = Awaited<ReturnType<typeof getOpenRouterClient>>;

// The time a helper has, from its start. half: whether less than half of it is gone, so a second try that takes as
// long as the first can still end in time.
export interface HelperClock { signal: AbortSignal; half: () => boolean }
export function helperClock(ms: number = AI_HELPER_LIMIT_MS): HelperClock {
  const started = performance.now();
  return { signal: AbortSignal.timeout(ms), half: () => performance.now() - started < ms / 2 };
}

export interface HelperCall {
  userId: string; sheetId: string;
  model: string; system: string; user: string; temperature: number;
  answerTokens: number; // what the answer needs on a model that doesn't think first (AI_HELPER_ANSWER_TOKENS)
  tools?: object[];
}
// cut: the model used all its room before it finished. whole: it finished by itself, not cut nor stopped by a filter.
export interface HelperReply { text: string; cut: boolean; whole: boolean; costUsd: number | null }

// The call is in the usage history (services/usage-calls.ts) as soon as it comes back: a second try asks the access
// token's spend cap first. Throws when no answer came, one that says so in a 200 included.
export async function askWriterModel(openai: WriterClient, call: HelperCall, clock: HelperClock): Promise<HelperReply> {
  await modelList(); // read for the two questions below; without it a model counts as one that thinks
  const body: Record<string, unknown> = {
    model: call.model, usage: { include: true },
    max_tokens: modelThinksFirst(call.model) === false ? call.answerTokens : aiMaxTokens(null),
    messages: [{ role: 'system', content: call.system }, { role: 'user', content: call.user }],
    ...(call.tools?.length ? { tools: call.tools } : {}),
  };
  if (modelTakesTemperature(call.model) !== false) body.temperature = call.temperature;
  const send = () => openai.chat.completions.create(body as never, { signal: clock.signal });
  let completion: any;
  try {
    completion = await send();
  } catch (error) {
    if (!('temperature' in body) || !refusesTemperature(error)) throw error;
    delete body.temperature;
    completion = await send();
  }
  const { costUsd, providerCostUsd } = usageOf(completion);
  recordOneCall(call.userId, call.sheetId, { costUsd, providerCostUsd });
  const choice = completion?.choices?.[0];
  const failed = completion?.error ?? choice?.error;
  if (failed || choice?.finish_reason === 'error') {
    throw new Error(typeof failed?.message === 'string' ? failed.message : 'the provider stopped with an error');
  }
  const finish = choice?.finish_reason, text = choice?.message?.content ?? '';
  return { text, cut: finish === 'length', whole: !finish || finish === 'stop', costUsd };
}

// Before a second try: true, go on; false, too little time is left; a refusal, when the first call took the access
// token it is for to its spend cap.
export function maySecondTry(userId: string, clock: HelperClock): RunFail | boolean {
  const capped = actorSpendRefusal(userId);
  return capped ? { fail: 'forbidden', message: capped } : clock.half();
}

// Why a call got no answer, in OpenRouter's words where it said why (too few credits, an unknown model).
export function noAnswer(model: string, error: unknown, clock: HelperClock): string {
  // An error page has its words in between tags.
  const said = (error instanceof Error ? error.message : '')
    .replace(/<[^<>]{0,500}>/g, ' ').replace(/\s+/g, ' ').trim();
  const late = clock.signal.aborted || error instanceof APIConnectionTimeoutError;
  const why = late ? `it took longer than ${AI_HELPER_LIMIT_MS / 60_000} minutes`
    : redactSecrets(said).slice(0, 300) || 'no reason given';
  return `${model} didn't answer (${why}).`;
}
export const ranOutOfRoom = (model: string): string =>
  `${model} used all its room before it finished an answer. A model that thinks first can spend it all on that: `
  + 'pick another one in Settings → AI';
