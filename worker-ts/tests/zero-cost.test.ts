import { describe, it, expect } from 'vitest';
import { defaultGenerationHandler, GenerationUnavailableError } from '../src/generation/runtime';
describe('generation cost policy', () => {
 it('does not fall back to an external paid provider when the native binding is absent', async () => {
  await expect(defaultGenerationHandler({kind:'motion',input:{theme:'water'},requestId:'cost-test'}, {DISABLE_PAID_PROVIDERS:'true', OPENAI_API_KEY:'must-not-be-used'})).rejects.toBeInstanceOf(GenerationUnavailableError);
 });
});
