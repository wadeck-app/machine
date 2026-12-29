import { parseActorLine } from './actorProtocol.js';

describe('parseActorLine', () => {
  it('reads a claim and a done line', () => {
    expect(parseActorLine('{"v":1,"claim":"p1"}')).toEqual({ kind: 'claim', id: 'p1' });
    expect(parseActorLine('{"v":1,"done":"p1","result":"applied"}')).toEqual({ kind: 'done', id: 'p1', result: 'applied' });
    expect(parseActorLine('{"v":1,"done":"p1","result":"failed","reason":"disk full"}')).toEqual({ kind: 'done', id: 'p1', result: 'failed', reason: 'disk full' });
  });

  it.each([
    ['starting', 'not JSON'],
    ['[1]', 'not a JSON object'],
    ['{"claim":"p1"}', '"v"'],
    ['{"v":2,"claim":"p1"}', '"v"'],
    ['{"v":1}', 'claim'],
    ['{"v":1,"claim":""}', 'claim'],
    ['{"v":1,"claim":7}', 'claim'],
    ['{"v":1,"claim":"p1","done":"p1","result":"applied"}', 'unknown key'],
    ['{"v":1,"claim":"p1","extra":1}', 'unknown key "extra"'],
    ['{"v":1,"done":"p1"}', 'result'],
    ['{"v":1,"done":"p1","result":"ok"}', 'result'],
    ['{"v":1,"done":"p1","result":"applied","reason":3}', 'reason'],
  ])('refuses %s, naming the cause and the fix', (line, cause) => {
    expect(() => parseActorLine(line)).toThrow(cause);
    expect(() => parseActorLine(line)).toThrow('stderr');
  });
});
