import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {once} from 'node:events';
import {chromium} from 'playwright';
import {createApp} from '../server/index.mjs';
import {questions} from '../server/majority-catalog.mjs';

async function fixture(t){
  const dir=await mkdtemp(join(tmpdir(),'majority-browser-'));
  const app=await createApp({dataDir:dir,appId:'majority',disableRateLimit:true});
  app.server.listen(0,'127.0.0.1');await once(app.server,'listening');
  t.after(async()=>{await new Promise(resolve=>app.server.close(resolve));await rm(dir,{recursive:true,force:true});});
  const browser=await chromium.launch();
  t.after(()=>browser.close());
  const url='http://127.0.0.1:'+app.server.address().port+'/majority/?q='+questions[0].id;
  return {app,browser,url};
}
async function assertEmpty(page,label){
  await page.locator('.question-box .pill').waitFor();
  assert.equal(await page.locator('.question-box .pill').textContent(),label);
  assert.equal(await page.locator('.result-line').count(),0);
  assert.equal(await page.locator('.choice').count(),2);
}
test('real empty sample, confirmed first answer and positive tie in both languages', {timeout:60000},async t=>{
  const {app,browser,url}=await fixture(t);
  const a=await browser.newContext({locale:'en-US',viewport:{width:320,height:800},reducedMotion:'reduce',colorScheme:'light'});
  const p=await a.newPage();
  const errors=[];p.on('pageerror',error=>errors.push(error.message));
  await p.goto(url);await assertEmpty(p,'No answers yet.');
  for(const [theme,actual] of [['dark','dark'],['light','light'],['system','light']]){
    const button=p.locator('[data-preference="theme"][data-value="'+theme+'"]');
    await button.focus();await button.press('Enter');
    assert.equal(await button.getAttribute('aria-pressed'),'true');
    assert.equal(await p.locator('html').getAttribute('data-theme'),actual);
    assert.equal(await p.evaluate(()=>getComputedStyle(document.documentElement).scrollbarWidth),'thin');
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'horizontal overflow');
    await assertEmpty(p,'No answers yet.');
  }
  await p.locator('[data-preference="language"][data-value="ru"]').click();
  await p.waitForFunction(()=>document.documentElement.lang==='ru'&&document.querySelector('.question-box .pill')?.textContent==='Пока нет ответов.');
  await assertEmpty(p,'Пока нет ответов.');
  const choice=p.locator('.choice[data-index="1"]');await choice.focus();await choice.press('Enter');
  await p.locator('.result-line').first().waitFor();
  assert.deepEqual(await p.locator('.result-line strong').allTextContents(),['0%','100%']);
  assert.match(await p.locator('.question-box .note').textContent(),/Ты на стороне большинства/);
  const b=await browser.newContext({locale:'en-US'});
  const other=await b.newPage();await other.goto(url);
  await other.locator('.choice[data-index="0"]').click();
  await other.locator('.result-line').first().waitFor();
  assert.deepEqual(await other.locator('.result-line strong').allTextContents(),['50%','50%']);
  assert.match(await other.locator('.question-box .note').textContent(),/It is a tie for now/);
  await p.reload();await p.locator('.result-line').first().waitFor();
  assert.deepEqual(await p.locator('.result-line strong').allTextContents(),['50%','50%']);
  assert.match(await p.locator('.question-box .note').textContent(),/Пока ничья/);
  assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM majority_answers').get().n,2);
  assert.deepEqual(errors,[]);
  await a.close();await b.close();
});

test('impossible answered zero tally does not render invented results', {timeout:30000},async t=>{
  const {app,browser,url}=await fixture(t);
  const context=await browser.newContext({locale:'en-US'});
  const page=await context.newPage();
  await page.route('**/api/majority',async route=>{
    const response=await route.fetch();
    const data=await response.json();
    data.questions[0].choice='1';
    await route.fulfill({response,json:data});
  });
  await page.goto(url);
  await page.locator('#reload').waitFor();
  assert.equal(await page.locator('.result-line').count(),0);
  assert.equal(await page.locator('.choice').count(),0);
  assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM majority_answers').get().n,0);
  await page.unroute('**/api/majority');
  await page.locator('#reload').click();
  await assertEmpty(page,'No answers yet.');
  await context.close();
});

test('unconfirmed answer stays locked to the same choice after an empty read and reload', {timeout:30000},async t=>{
  const {app,browser,url}=await fixture(t);
  const context=await browser.newContext({locale:'en-US',viewport:{width:320,height:800}});
  const page=await context.newPage();
  const posts=[];
  let interrupt=true;
  await page.route('**/api/majority',async route=>{
    if(route.request().method()==='POST'){
      posts.push(route.request().postDataJSON());
      if(interrupt){interrupt=false;await route.abort('timedout');return;}
    }
    await route.continue();
  });
  await page.goto(url);await assertEmpty(page,'No answers yet.');
  await page.locator('.choice[data-index="1"]').click();
  await page.locator('#check-answer').waitFor();
  await page.locator('.choice[data-index="1"]:enabled').waitFor();
  assert.equal(await page.locator('.choice[data-index="0"]').isDisabled(),true);
  assert.equal(await page.locator('.choice[data-index="1"]').isEnabled(),true);
  assert.equal(posts.length,1);
  assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM majority_answers').get().n,0);
  await page.locator('#check-answer').click();
  await page.locator('.choice[data-index="1"]:enabled').waitFor();
  assert.equal(await page.locator('.choice[data-index="0"]').isDisabled(),true);
  assert.equal(posts.length,1);
  await page.reload();
  await page.locator('#check-answer').waitFor();
  assert.equal(await page.locator('.choice[data-index="0"]').isDisabled(),true);
  await page.locator('.choice[data-index="1"]').click();
  await page.locator('.result-line').first().waitFor();
  assert.deepEqual(posts,[posts[0],posts[0]]);
  assert.equal(await page.locator('#check-answer').count(),0);
  assert.deepEqual(await page.locator('.result-line strong').allTextContents(),['0%','100%']);
  assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM majority_answers').get().n,1);
  await context.close();
});

test('lost acknowledgement after commit keeps the exact choice until a successful status check', {timeout:30000},async t=>{
  const {app,browser,url}=await fixture(t);
  const context=await browser.newContext({locale:'en-US',viewport:{width:320,height:800}});
  const page=await context.newPage();
  const posts=[];
  let rejectReads=false;
  await page.route('**/api/majority',async route=>{
    if(route.request().method()==='POST'){
      posts.push(route.request().postDataJSON());
      const response=await route.fetch();
      assert.equal(response.ok(),true);
      rejectReads=true;
      await route.abort('timedout');return;
    }
    if(rejectReads){await route.abort('timedout');return;}
    await route.continue();
  });
  await page.goto(url);await assertEmpty(page,'No answers yet.');
  const choice=page.locator('.choice[data-index="1"]');
  const label=await choice.textContent();
  await choice.focus();await choice.press('Enter');
  await page.locator('.choice[data-index="1"]:enabled').waitFor();
  assert.equal(await page.locator('#pending-choice').textContent(),label);
  assert.equal(await choice.getAttribute('aria-describedby'),'pending-choice-message pending-choice');
  assert.equal(await choice.evaluate(el=>document.activeElement===el),true);
  assert.equal(await page.locator('.choice[data-index="0"]').isDisabled(),true);
  assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM majority_answers').get().n,1);
  rejectReads=false;
  await page.locator('#check-answer').click();
  await page.locator('.result-line').first().waitFor();
  assert.equal(posts.length,1);
  assert.equal(await page.locator('#pending-choice').count(),0);
  assert.deepEqual(await page.locator('.result-line strong').allTextContents(),['0%','100%']);
  assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM majority_answers').get().n,1);
  await context.close();
});
