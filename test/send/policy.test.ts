import { expect, test } from 'vitest';
import { effectiveEmptyTextStrategy, sendPolicy } from '../../src/capabilities/send/policy.ts';
import { resolveAgentSection } from '../../src/platform/config/resolve.ts';

const defaults = resolveAgentSection(undefined);

test('the optional send switches are off by default, except the duplicate guard', () => {
  const {
    send_disallow_blank_lines: _blankLines,
    allow_reply_message_multiple_times: _repeatedReplies,
    send_duplicate_guard_enabled: _duplicateGuard,
    ...unset
  } = defaults;
  const policy = sendPolicy(unset);
  expect(policy.disallowBlankLines).toBe(false);
  expect(policy.allowReplyMessageMultipleTimes).toBe(false);
  expect(policy.duplicateSendGuard).toBeDefined();
});

test('every configured send setting reaches the policy', () => {
  const policy = sendPolicy({
    ...defaults,
    rate_limits: { ...defaults.rate_limits, sends_per_window: 7, window_seconds: 11 },
    send_max_text_length: 777,
    send_disallow_blank_lines: true,
    allow_reply_message_multiple_times: true,
    send_duplicate_guard_enabled: false,
    send_empty_text_strategy: 'random_text',
    send_empty_text_fallback_texts: ['hm'],
  });
  expect(policy).toEqual({
    sendRateLimit: { sendsPerWindow: 7, windowSeconds: 11 },
    maxTextLength: 777,
    disallowBlankLines: true,
    allowReplyMessageMultipleTimes: true,
    emptyTextStrategy: 'random_text',
    emptyTextFallback: ['hm'],
  });
});

test('the duplicate guard reports each rejection to the run that asked for it', () => {
  let rejections = 0;
  const policy = sendPolicy(defaults, () => {
    rejections += 1;
  });
  policy.duplicateSendGuard?.onRejected();
  policy.duplicateSendGuard?.onRejected();
  expect(rejections).toBe(2);
});

test('fallback texts stay out of the policy unless the strategy sends them', () => {
  const policy = sendPolicy({
    ...defaults,
    send_empty_text_strategy: 'silent_success',
    send_empty_text_fallback_texts: ['hm'],
  });
  expect(policy.emptyTextFallback).toBeUndefined();
  expect(effectiveEmptyTextStrategy(policy)).toBe('silent_success');
});
