import { readFileSync } from 'node:fs';
import type { QuestionDTO } from '../../shared/events.js';

/** Pitanje kako stoji u content/questions.json (sa tačnim odgovorom — nikad se ne šalje klijentu). */
export interface Question extends QuestionDTO {
  /** Indeks tačnog odgovora u choices. */
  answer: number;
  /** 1 = lako, 2 = srednje, 3 = teško */
  difficulty: 1 | 2 | 3;
}

export function toDTO(q: Question): QuestionDTO {
  return { id: q.id, ide: q.ide, text: q.text, choices: [...q.choices] };
}

/** Proverava format; baca grešku sa spiskom svih problema da autor sadržaja zna šta da popravi. */
export function validateQuestions(data: unknown): Question[] {
  if (!Array.isArray(data)) throw new Error('questions.json mora biti niz pitanja');
  if (data.length === 0) throw new Error('questions.json ne sme biti prazan');

  const errors: string[] = [];
  const ids = new Set<string>();

  data.forEach((q: any, i) => {
    const where = `pitanje #${i} (${q?.id ?? 'bez id'})`;
    if (typeof q?.id !== 'string' || !q.id) errors.push(`${where}: nedostaje id`);
    else if (ids.has(q.id)) errors.push(`${where}: duplikat id`);
    else ids.add(q.id);
    if (typeof q?.ide !== 'string' || !q.ide) errors.push(`${where}: nedostaje ide`);
    if (typeof q?.text !== 'string' || !q.text) errors.push(`${where}: nedostaje text`);
    if (!Array.isArray(q?.choices) || q.choices.length !== 4 || q.choices.some((c: unknown) => typeof c !== 'string' || !c))
      errors.push(`${where}: choices mora imati tačno 4 neprazna stringa`);
    else if (new Set(q.choices).size !== 4) errors.push(`${where}: choices sadrži duplikate`);
    if (!Number.isInteger(q?.answer) || q.answer < 0 || q.answer > 3) errors.push(`${where}: answer mora biti 0–3`);
    if (![1, 2, 3].includes(q?.difficulty)) errors.push(`${where}: difficulty mora biti 1, 2 ili 3`);
  });

  if (errors.length) throw new Error(`Neispravan questions.json:\n  - ${errors.join('\n  - ')}`);
  return data as Question[];
}

export function loadQuestions(path: string): Question[] {
  return validateQuestions(JSON.parse(readFileSync(path, 'utf8')));
}
