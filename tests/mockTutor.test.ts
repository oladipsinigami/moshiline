import { describe, expect, it } from 'vitest';
import { MockProvider } from '../src/llm/mock.js';
import type { ChatMessage } from '../src/llm/types.js';
import type { PersonaId } from '../src/config/personas.js';

async function collectTurn(
  llm: MockProvider,
  personaId: PersonaId,
  messages: ChatMessage[],
  isEnglishQuestionTurn = false,
): Promise<string> {
  const controller = new AbortController();
  let out = '';
  for await (const ev of llm.streamTurn({
    systemPrompt: 'test',
    messages,
    activePersonaId: personaId,
    signal: controller.signal,
    isEnglishQuestionTurn,
  })) {
    if (ev.type === 'token') out += ev.text;
  }
  return out;
}

describe('Upgraded MockProvider bilingual tutor & rotating dialogue', () => {
  const llm = new MockProvider({ chunkDelayMs: 0, chunkSize: 100 });

  it('handles Whisper phonetic variant "disudisu" with English coaching and Japanese correction', async () => {
    const reply = await collectTurn(llm, 'ja_standard', [
      { role: 'user', content: 'Hold on, watashi wa no disudisu' },
    ]);
    expect(reply).toContain('<en>');
    expect(reply).toContain('私は学生です');
    expect(reply).toContain('<correction');
  });

  it('catches expanded register & grammar mistakes across JA, ES, and ZH', async () => {
    const jaRough = await collectTurn(llm, 'ja_standard', [
      { role: 'user', content: 'omae nani?' },
    ]);
    expect(jaRough).toContain('Takeshi');
    expect(jaRough).toContain('すみません、もう少し丁寧に話します。');
    expect(jaRough).toContain('<correction');

    const esFormalToStreet = await collectTurn(llm, 'es_pana', [
      { role: 'user', content: 'Hola, ¿cómo está usted?' },
    ]);
    expect(esFormalToStreet).toContain('usted');
    expect(esFormalToStreet).toContain('¿Qué pasa, tío? ¿Todo bien?');

    const esSerEstar = await collectTurn(llm, 'es_socio', [
      { role: 'user', content: 'Hola, soy bien hoy' },
    ]);
    expect(esSerEstar).toContain('estar');
    expect(esSerEstar).toContain('Estoy bien, gracias.');

    const zhAge = await collectTurn(llm, 'zh_pro', [
      { role: 'user', content: '我有20岁' },
    ]);
    expect(zhAge).toContain('我二十岁。');
    expect(zhAge).toContain('<correction');
  });

  it('answers common "how do I say" phrasebook requests in the active persona register', async () => {
    const ja = await collectTurn(llm, 'ja_standard', [
      { role: 'user', content: 'How do I say thank you?' },
    ]);
    expect(ja).toContain('ありがとうございます。');

    const es = await collectTurn(llm, 'es_ejecutivo', [
      { role: 'user', content: 'How do I say thank you?' },
    ]);
    expect(es).toContain('Muchas gracias, le agradezco mucho.');

    const zh = await collectTurn(llm, 'zh_youth', [
      { role: 'user', content: 'How do I say thank you?' },
    ]);
    expect(zh).toContain('谢谢你呀，你真好！');
  });

  it('rotates natural in-character replies across multiple turns and handles gratitude', async () => {
    const t0 = await collectTurn(llm, 'ja_standard', [
      { role: 'user', content: 'こんにちは' },
    ]);
    const t1 = await collectTurn(llm, 'ja_standard', [
      { role: 'user', content: 'こんにちは' },
      { role: 'assistant', content: t0 },
      { role: 'user', content: '元気です' },
    ]);
    expect(t0).toContain('とても');
    expect(t1).not.toBe(t0);

    const thanks = await collectTurn(llm, 'es_pana', [
      { role: 'user', content: '¡Muchas gracias!' },
    ]);
    expect(thanks).toContain('De nada');
  });
});
