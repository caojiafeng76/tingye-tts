import { describe, expect, it } from 'vitest';
import { JsonObjectStream } from '../lib/tts/json-stream.ts';
import { describeError } from '../lib/tts/volc.ts';

describe('JsonObjectStream', () => {
  it('解析换行分隔的对象', () => {
    const p = new JsonObjectStream();
    expect(p.push('{"code":0,"data":"AAA"}\n{"code":20000000,"message":"ok"}\n')).toEqual([
      { code: 0, data: 'AAA' },
      { code: 20000000, message: 'ok' },
    ]);
  });

  it('解析首尾相接、没有分隔符的对象', () => {
    const p = new JsonObjectStream();
    expect(p.push('{"a":1}{"b":2}')).toEqual([{ a: 1 }, { b: 2 }]);
  });

  it('对象被切成任意多块时能拼起来', () => {
    const full = '{"code":0,"data":"QUJD","sentence":{"text":"你好{}","words":[]}}\n{"code":20000000}';
    for (let cut = 1; cut < full.length; cut++) {
      const p = new JsonObjectStream();
      const got = [...p.push(full.slice(0, cut)), ...p.push(full.slice(cut))];
      expect(got).toHaveLength(2);
    }
  });

  it('字符串里的括号和转义引号不影响切分', () => {
    const p = new JsonObjectStream();
    expect(p.push('{"m":"a}\\"{b"}')).toEqual([{ m: 'a}"{b' }]);
  });
});

describe('describeError', () => {
  it('音色未授权给出中文提示', () => {
    expect(describeError(45000000, 'speaker permission denied')).toContain('音色未授权');
  });
  it('HTTP 401 提示鉴权失败', () => {
    expect(describeError(undefined, 'unauthorized', 401)).toContain('鉴权失败');
  });
  it('资源 ID 不匹配', () => {
    expect(describeError(undefined, 'resource ID is mismatched with speaker related resource')).toContain('资源 ID');
  });
});
