import { describe, expect, it } from 'vitest';
import { errors } from '@strapi/utils';

import { decodeBase64, resolveUploadSource } from './upload-tool';
import { mediaUploadInputSchema } from './schemas';

describe('resolveUploadSource', () => {
  it('accepts base64 with a file name', () => {
    expect(resolveUploadSource({ base64: 'aGk=', fileName: 'hi.txt' })).toEqual({
      kind: 'base64',
      fileName: 'hi.txt',
    });
  });

  it('accepts a lone url', () => {
    expect(resolveUploadSource({ url: 'https://example.test/a.png' })).toEqual({
      kind: 'url',
      url: 'https://example.test/a.png',
    });
  });

  it.each([{ Multimedia: true }, {}, { base64: 'aGk=', url: 'https://example.test/a.png' }])(
    'rejects %j (exactly one of base64/url)',
    (args) => {
      expect(() => resolveUploadSource(args as never)).toThrow(errors.ValidationError);
    }
  );

  it('rejects base64 without a file name', () => {
    expect(() => resolveUploadSource({ base64: 'aGk=' })).toThrow(errors.ValidationError);
  });

  it('rejects unknown keys at the schema level', () => {
    expect(() =>
      mediaUploadInputSchema.parse({ url: 'https://example.test/a.png', file: 1 })
    ).toThrow();
  });
});

describe('decodeBase64', () => {
  it('decodes within the cap', () => {
    expect(decodeBase64(Buffer.from('hello').toString('base64'), 16).toString()).toBe('hello');
  });

  it('rejects an over-long payload before decoding', () => {
    expect(() => decodeBase64('a'.repeat(1024), 16)).toThrow(/too large/i);
  });

  it('rejects empty output', () => {
    expect(() => decodeBase64('', 1024)).toThrow(/empty/);
  });
});
