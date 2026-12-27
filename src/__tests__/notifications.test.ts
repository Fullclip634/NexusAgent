import { describe, expect, it } from 'vitest';
import {
  buildTurnNotification,
  notificationPreview,
  shouldNotifyTurnEnd,
} from '../lib/notifications';

const thread = { id: 't1', title: 'Fix the composer', muted: false };
const message = { content: 'All done. The footer stays on one row now.', error: undefined, stopped: false };

describe('turn-end notifications', () => {
  it('notifies when unfocused and enabled', () => {
    expect(
      shouldNotifyTurnEnd({
        settings: { notifyOnTurnEnd: true },
        thread,
        message,
        focused: false,
      }),
    ).toBe(true);
  });

  it('stays quiet while the window is focused, muted, or opted out', () => {
    expect(
      shouldNotifyTurnEnd({
        settings: {},
        thread,
        message,
        focused: true,
      }),
    ).toBe(false);
    expect(
      shouldNotifyTurnEnd({
        settings: {},
        thread: { ...thread, muted: true },
        message,
        focused: false,
      }),
    ).toBe(false);
    expect(
      shouldNotifyTurnEnd({
        settings: { notifyOnTurnEnd: false },
        thread,
        message,
        focused: false,
      }),
    ).toBe(false);
  });

  it('does not notify for stopped replies or empty silent replies', () => {
    expect(
      shouldNotifyTurnEnd({
        settings: {},
        thread,
        message: { ...message, stopped: true },
        focused: false,
      }),
    ).toBe(false);
    expect(
      shouldNotifyTurnEnd({
        settings: {},
        thread,
        message: { content: '   ', error: undefined, stopped: false },
        focused: false,
      }),
    ).toBe(false);
  });

  it('notifies on errors even without reply text', () => {
    expect(
      shouldNotifyTurnEnd({
        settings: {},
        thread,
        message: { content: '', error: 'Request timed out', stopped: false },
        focused: false,
      }),
    ).toBe(true);
  });

  it('builds a plain-text preview without markdown or code fences', () => {
    const preview = notificationPreview(
      '## Summary\n\n```ts\nconst secret = 1;\n```\nFixed **the** [composer](https://example.com) bug.',
    );
    expect(preview).toBe('Summary Fixed the composer bug.');
    expect(notificationPreview('x'.repeat(300), 20)).toHaveLength(20);
  });

  it('builds error and success bodies', () => {
    expect(buildTurnNotification({ title: 'Thread A' }, { content: 'Done', error: undefined })).toEqual({
      title: 'Thread A',
      body: 'Done',
    });
    expect(buildTurnNotification({ title: '' }, { content: '', error: 'Rate limited' })).toEqual({
      title: 'NexusAgent',
      body: 'Reply failed: Rate limited',
    });
  });
});
