import test from 'node:test';
import assert from 'node:assert/strict';
import { hashPassword, verifyPassword, LoginBudget, token, tokenFormat } from '../src/security.mjs';

test('password verification stays one-way and rejects invalid stored encodings',async()=>{
 const password='local fixture long password';
 const hash=await hashPassword(password);
 assert.notEqual(hash,await hashPassword(password));
 assert.equal(await verifyPassword(password,hash),true);
 assert.equal(await verifyPassword('wrong local fixture password',hash),false);
 assert.equal(await verifyPassword(password,'bad'),false);
 assert.equal(await verifyPassword(password,null),false);
});
test('bounded login window expires, caps keys, and fails closed',()=>{
 const b=new LoginBudget({window:50,limit:2,cap:1});
 assert.ok(b.take('one',0));assert.ok(b.take('one',1));assert.equal(b.take('one',2),false);
 assert.equal(b.take('two',49),false);assert.ok(b.take('two',50));
});
test('session tokens are distinct and format constrained',()=>{
 const a=token(),b=token();
 assert.ok(tokenFormat(a));assert.notEqual(a,b);assert.ok(!tokenFormat(a+'='));
});
