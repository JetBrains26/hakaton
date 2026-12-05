import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadQuestions, toDTO, validateQuestions } from '../src/questions.js';

describe('content/questions.json', () => {
  it('je ispravnog formata', () => {
    const questions = loadQuestions(resolve(process.cwd(), 'content/questions.json'));
    expect(questions.length).toBeGreaterThan(0);
  });
});

describe('validateQuestions', () => {
  const valid = { id: 'x', ide: 'WebStorm', text: '?', choices: ['a', 'b', 'c', 'd'], answer: 0, difficulty: 1 };

  it('prihvata ispravno pitanje', () => {
    expect(() => validateQuestions([valid])).not.toThrow();
  });

  it('odbija pogrešan broj odgovora, answer van opsega i duple id-jeve', () => {
    expect(() => validateQuestions([{ ...valid, choices: ['a', 'b', 'c'] }])).toThrow(/tačno 4/);
    expect(() => validateQuestions([{ ...valid, answer: 4 }])).toThrow(/answer/);
    expect(() => validateQuestions([valid, valid])).toThrow(/duplikat/);
  });
});

describe('toDTO', () => {
  it('nikad ne šalje tačan odgovor klijentu', () => {
    const dto = toDTO({ id: 'x', ide: 'IDEA', text: '?', choices: ['a', 'b', 'c', 'd'], answer: 2, difficulty: 1 });
    expect(dto).not.toHaveProperty('answer');
    expect(dto).not.toHaveProperty('difficulty');
  });
});
