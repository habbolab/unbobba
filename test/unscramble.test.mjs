import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { decodeStrings } from '../lib/decode.mjs';
import { dropErrorSalts, dropNameHelpers, foldStoredValues, straightenOrder } from '../lib/unscramble.mjs';
import { HELPERS, run, scratch } from './helpers.mjs';

const encode = (text) =>
  Buffer.from(text)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/[a-z]/gi, (c) => (c < 'a' ? c.toLowerCase() : c.toUpperCase()));
const DECODE =
  'for(var c="abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789+/=",f="",l="",b=0,_,u,p=0;u=d.charAt(p++);~u&&(_=b%4?_*64+u:u,b++%4)?f+=String.fromCharCode(255&_>>(-2*b&6)):0)u=c.indexOf(u);' +
  'for(var m=0;m<f.length;m++)l+="%"+("00"+f.charCodeAt(m).toString(16)).slice(-2);return decodeURIComponent(l)';

// A table of strings as the vendor's build writes it: `turned` entries away from its place, put back when the numbers
// some of its entries start with add up to 42.
const decoder = (strings, { turned = 2, sum = 'parseInt(r(5))/1+-parseInt(r(6))/2*3' } = {}) => {
  const table = [...strings.slice(-turned), ...strings.slice(0, -turned)].map(encode);
  return (
    `function T(){var t=${JSON.stringify(table)};return T=n(function(){return t},"_0x1"),T()}n(T,"_0x1");` +
    `function D(i,e){i=i-5;var t=T();var a=t[i];var g=n(function(d){${DECODE}},"_0x3");return g(a)}n(D,"_0x2");` +
    `(function(e,t){let r=D;let a=e();for(;;)try{if(${sum}===t)break;a.push(a.shift())}catch{a.push(a.shift())}})(T,42);var W=D;`
  );
};

test('string decoders and copies of the name helper leave the bundle, and the program runs the same', async () => {
  const script =
    HELPERS +
    decoder(['48ab', '4cd', 'é b']) +
    'var d=Object.defineProperty,c=n((i,e)=>d(i,"name",{value:e,configurable:!0}),"__name");' +
    'var K=class{static{n(this,"K")}static{c(this,"K")}f(){let e=D;return c(()=>1,D(6)).name+D(7)}};globalThis.result=new K().f();';
  const decoded = decodeStrings(script);
  assert.deepEqual(
    [decoded.replaced, decoded.left],
    [4, 0],
    'two in the class and two in the sum that turns the table',
  );
  const clean = dropNameHelpers(decoded.text);
  assert.equal(
    clean,
    `${HELPERS}var K=class{static{n(this,"K")}f(){return n(()=>1,"4cd").name+"é b"}};globalThis.result=new K().f();`,
  );
  assert.equal(run(clean), run(script));
});

test('operations and texts moved into an object with random keys go back to where they are used', async () => {
  const stored =
    'aBcde:n(function(r,a){return r>=a},"aBcde"),fGhij:n(function(r,a){return r+a},"fGhij"),kLmno:n(function(r,a,b){return r(a,b)},"kLmno"),pQrst:"unload"';
  const script =
    `function f(x,y,z,g){let s={${stored}},w=2;if(!s.aBcde(x,y)&&s.aBcde(s.fGhij(x,1),y||z))return s.kLmno(g,s.fGhij(x,y)*2,s.pQrst);` +
    'return x-s.fGhij(y,z)+{uVwxy:n(function(d,c){return d<c},"uVwxy")}.uVwxy(x,w)}';
  assert.equal(
    foldStoredValues(script),
    'function f(x,y,z,g){let w=2;if(!(x>=y)&&x+1>=(y||z))return g((x+y)*2,"unload");return x-(y+z)+(x<w)}',
  );
  assert.equal(
    foldStoredValues('function f(a,b){let s={KqWRR:n(function(f,l){return f==l},"KqWRR")};return!s.KqWRR(a,null)&&b}'),
    'function f(a,b){return a!=null&&b}',
  );
  const plain = 'function f(){let c={color:"red"};return c.color}';
  assert.equal(foldStoredValues(plain), plain, 'an object of its own stays');
  assert.equal(dropErrorSalts('throw new Error(`46bc21bea416e25b ${e}`)'), 'throw new Error(`${e}`)');
});

test('a function cut into the cases of a switch runs from top to bottom again', async () => {
  const script =
    'function f(a){let t="2|0|1".split("|"),r=0,k=1;for(;;){switch(t[r++]){case"0":a.push(k);continue;case"1":return a;case"2":a&&a.push(0);continue}break}}';
  assert.equal(straightenOrder(script), 'function f(a){let k=1;a&&a.push(0);a.push(k);return a;}');
});

test('a decoder is read, never run', (t) => {
  const marker = join(scratch(t), 'ran');
  const evil = `parseInt(this.constructor.constructor("return process")().getBuiltinModule("fs").writeFileSync(${JSON.stringify(marker)},"x"))`;
  assert.throws(() => decodeStrings(HELPERS + decoder(['48ab', '4cd', 'x'], { sum: evil })));
  assert.equal(existsSync(marker), false);
});
