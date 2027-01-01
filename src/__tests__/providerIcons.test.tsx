import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  ProviderBadge,
  ProviderIcon,
  resolveProviderIcon,
} from '../components/ProviderIcon';

describe('provider icon resolution', () => {
  it('maps every local CLI id and tool key to its own brand mark', () => {
    const expected = {
      'claude-cli': 'claudecode',
      'codex-cli': 'codex',
      'antigravity-cli': 'antigravity',
      'opencode-cli': 'opencode',
      'copilot-cli': 'copilot',
      'codebuddy-cli': 'codebuddy',
      'cline-cli': 'cline',
      'gemini-cli': 'gemini',
      'kilo-cli': 'kilo',
      'pi-cli': 'pi',
      'hermes-cli': 'hermes',
      'cursor-cli': 'cursor',
      'grok-cli': 'grok',
    } as const;
    for (const [id, icon] of Object.entries(expected)) {
      expect(resolveProviderIcon(id)).toBe(icon);
      expect(resolveProviderIcon(id.replace('-cli', ''))).toBe(icon);
    }
  });

  it('renders the official Cursor and xAI marks for the two newest CLIs', () => {
    const cursor = renderToStaticMarkup(<ProviderIcon providerId="cursor-cli" />);
    expect(cursor).toContain('viewBox="0 0 24 24"');
    expect(cursor).toContain('M11.503.131 1.891 5.678');
    const grok = renderToStaticMarkup(<ProviderIcon providerId="grok-cli" />);
    expect(grok).toContain('viewBox="0 0 512 196"');
    expect(grok).toContain('M512 .18c-59.067 4.815');
  });

  it('maps direct API providers to their model family', () => {
    expect(resolveProviderIcon('anthropic', { model: 'claude-opus-4-6' })).toBe(
      'claude',
    );
    expect(resolveProviderIcon('openai', { model: 'gpt-5.4' })).toBe('openai');
    expect(resolveProviderIcon('gemini', { model: 'gemini-3-pro-preview' })).toBe(
      'gemini',
    );
  });

  it('maps connection presets and default connection ids', () => {
    expect(resolveProviderIcon('openai-compatible:deepseek')).toBe('deepseek');
    expect(resolveProviderIcon('openai-compatible:conn_1', { preset: 'groq' })).toBe(
      'groq',
    );
    expect(resolveProviderIcon('openai-compatible:conn_2', { preset: 'ollama' })).toBe(
      'ollama',
    );
    expect(resolveProviderIcon('openai-compatible:conn_3', { preset: 'lmstudio' })).toBe(
      'lmstudio',
    );
    expect(
      resolveProviderIcon('openai-compatible:conn_4', { preset: 'openrouter' }),
    ).toBe('openrouter');
    expect(resolveProviderIcon('custom')).toBe('custom');
  });

  it('infers a model family for custom endpoints from the model id', () => {
    const cases: Array<[string, string]> = [
      ['deepseek-chat', 'deepseek'],
      ['deepseek/deepseek-reasoner', 'deepseek'],
      ['gpt-4o-mini', 'openai'],
      ['openai/o3', 'openai'],
      ['o4-mini', 'openai'],
      ['claude-sonnet-4-6', 'claude'],
      ['gemini-2.5-flash', 'gemini'],
      ['qwen2.5-coder:7b', 'qwen'],
      ['llama-3.3-70b-versatile', 'meta'],
      ['mistral-large-latest', 'mistral'],
      ['moonshot-v1-128k', 'moonshot'],
      ['kimi-k2', 'moonshot'],
    ];
    for (const [model, icon] of cases) {
      expect(resolveProviderIcon('openai-compatible:conn_x', { model })).toBe(icon);
    }
    expect(resolveProviderIcon('openai-compatible:conn_x', { model: 'my-model' })).toBe(
      'custom',
    );
    expect(resolveProviderIcon('openai-compatible:conn_x')).toBe('custom');
  });

  it('prefers an explicit preset over model-name inference', () => {
    expect(
      resolveProviderIcon('openai-compatible:conn_x', {
        preset: 'groq',
        model: 'llama-3.3-70b-versatile',
      }),
    ).toBe('groq');
  });

  it('falls back to the generic globe for unknown providers', () => {
    expect(resolveProviderIcon()).toBe('custom');
    expect(resolveProviderIcon('some-future-cli')).toBe('custom');
  });
});

describe('provider icon rendering', () => {
  it('renders brand glyphs inline without network requests', () => {
    const html = renderToStaticMarkup(<ProviderIcon providerId="openai" />);
    expect(html).toContain('<svg');
    expect(html).toContain('aria-hidden="true"');
    expect(html).not.toContain('src="http');
    expect(html).not.toContain('href="http');
    expect(html).not.toContain('url(http');
  });

  it('uses the official multicolor Gemini star with unique gradient ids per instance', () => {
    const html = renderToStaticMarkup(
      <>
        <ProviderIcon providerId="gemini" />
        <ProviderIcon providerId="gemini" />
      </>,
    );
    const gradientIds = [...html.matchAll(/linearGradient id="([^"]+)"/g)].map(
      (match) => match[1],
    );
    expect(gradientIds).toHaveLength(2);
    expect(new Set(gradientIds).size).toBe(2);
    expect(html).toContain('#439DDF');
    expect(html).toContain('#D6645D');
  });

  it('renders the Antigravity mark as an inline data image', () => {
    const html = renderToStaticMarkup(<ProviderIcon providerId="antigravity-cli" />);
    expect(html).toContain('<img');
    expect(html).toContain('src="data:image/svg+xml;charset=utf-8,');
    expect(html).toContain('aria-hidden="true"');
  });

  it('renders the Kilo and Pi marks as inline currentColor paths', () => {
    for (const providerId of ['kilo-cli', 'pi-cli']) {
      const html = renderToStaticMarkup(<ProviderIcon providerId={providerId} />);
      expect(html).toContain('<svg');
      expect(html).toContain('fill="currentColor"');
      expect(html).not.toContain('src="http');
      expect(html).not.toContain('href="http');
    }
  });

  it('renders the Hermes mark as an inline data image', () => {
    const html = renderToStaticMarkup(<ProviderIcon providerId="hermes-cli" />);
    expect(html).toContain('<img');
    expect(html).toContain('src="data:image/png;base64,');
    expect(html).toContain('aria-hidden="true"');
  });

  it('exposes an accessible name only when a title is provided', () => {
    const named = renderToStaticMarkup(
      <ProviderIcon providerId="cline-cli" title="Cline CLI" />,
    );
    expect(named).toContain('role="img"');
    expect(named).toContain('aria-label="Cline CLI"');
    expect(named).not.toContain('aria-hidden="true"');

    const decorative = renderToStaticMarkup(<ProviderIcon providerId="cline-cli" />);
    expect(decorative).toContain('aria-hidden="true"');
    expect(decorative).not.toContain('role="img"');
  });

  it('wraps glyphs in a decorative badge tile', () => {
    const html = renderToStaticMarkup(
      <ProviderBadge providerId="codex-cli" size={24} />,
    );
    expect(html).toContain('width:24px');
    expect(html).toContain('height:24px');
    expect(html).toContain('aria-hidden="true"');
  });
});
