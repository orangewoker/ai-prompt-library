from pathlib import Path
import json
ROOT=Path(__file__).resolve().parents[2]
source=(ROOT / 'browser_extension/src/content.js').read_text(encoding='utf-8').replace("mode: 'closed'", "mode: 'open'")
mock='''window.listeners=[];window.store={settings:{showOnHover:true,categoryIds:[1],providerId:2}};
window.chrome={storage:{local:{get:async()=>window.store,set:async p=>Object.assign(window.store,p)},onChanged:{addListener:()=>{}}},runtime:{onMessage:{addListener:f=>window.listeners.push(f)},sendMessage:async m=>{
if(m.type==='vpl-bootstrap'){if(!window.online)await new Promise(r=>window.connect=r);return {ok:true,data:{settings:window.store.settings,categories:[{id:1,name:'默认'}]}};}
if(m.type==='vpl-collect-refresh')return {ok:true,data:{categories:[{id:1,name:'默认'}],providers:[],profiles:[]}};
if(m.type==='vpl-capture'){window.captures=(window.captures||0)+1;return await new Promise(r=>window.uploadDone=()=>r({ok:true,status:'processing',assetId:42}));}
return {ok:true};}}};'''
html='<html><body style="background:#eef2f7;font-family:system-ui"><h2>采集器交互测试</h2><div style="position:relative;width:440px;height:340px;margin:60px"><img id="sample" width="440" height="340" src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=" style="background:#5b83ac"><div id="overlay" style="position:absolute;inset:0;background:#5686b322">模拟图片遮罩</div></div><script>'+mock+'</script><script>'+source+'</script></body></html>'
code='''async (page) => {
 await page.setViewportSize({width:1100,height:800});
 await page.setContent(HTML);
 const button=page.locator('#vpl-collector-root .vpl-btn');
 await button.waitFor({state:'visible'});
 console.log('PASS button visible while bootstrap is offline');
 await page.evaluate(()=>{window.online=true;window.connect();});
 await page.locator('#overlay').hover();
 await page.waitForTimeout(180);
 let box=await button.boundingBox();
 if(box.x>600)throw Error('overlay image not detected');
 await page.mouse.move(box.x+18,box.y+18);await page.mouse.down();await page.mouse.move(850,150,{steps:8});await page.mouse.up();
 await page.waitForTimeout(100);
 if(await page.evaluate(()=>window.captures||0))throw Error('drag triggered upload');
 if(!(await page.evaluate(()=>window.store.collectorPosition)))throw Error('drag position not persisted');
 console.log('PASS overlay detection, drag and persistence without accidental upload');
 await button.click();
 await page.waitForFunction(()=>!!window.uploadDone);
 if(!(await button.getAttribute('class')).includes('vpl-working'))throw Error('upload spinner missing');
 await page.evaluate(()=>window.uploadDone());
 await page.waitForTimeout(100);
 if(!(await button.textContent()).includes('反推'))throw Error('analysis state missing');
 await page.evaluate(()=>window.listeners.forEach(fn=>fn({type:'vpl-job-finished',payload:{assetId:99,status:'completed',prompt:'wrong result'}},null,()=>{})));
 if(!(await button.textContent()).includes('反推'))throw Error('unrelated result replaced task');
 const prompt='自然光人像，街边水果摊，浅景深，胶片色调。完整提示词测试。';
 await page.evaluate(text=>window.listeners.forEach(fn=>fn({type:'vpl-job-finished',payload:{assetId:42,status:'completed',prompt:text}},null,()=>{})),prompt);
 const result=page.locator('.vpl-result');
 await result.waitFor({state:'visible'});
 if(await result.locator('textarea').inputValue()!==prompt)throw Error('full result missing');
 if((await button.getAttribute('class')).includes('vpl-working'))throw Error('spinner did not stop');
 const rb=await result.boundingBox();box=await button.boundingBox();
 if(rb.y<box.y+box.height)throw Error('result not below icon');
 console.log('PASS upload/analysis animation, task identity and full result below icon');
 await page.screenshot({path:'D:/AIGC/00DS/AI-pml/.tmp/floating-result.png'});
 await result.locator('.vpl-result-close').click();
 if(await result.isVisible())throw Error('collapse failed');
 await button.click();await page.waitForFunction(()=>!!window.uploadDone);await page.evaluate(()=>window.uploadDone());
 await page.waitForTimeout(100);
 await page.evaluate(()=>window.listeners.forEach(fn=>fn({type:'vpl-job-finished',payload:{assetId:42,status:'failed',error:'模型暂不可用'}},null,()=>{})));
 if(!(await result.locator('textarea').inputValue()).includes('模型暂不可用'))throw Error('failure missing');
 console.log('PASS result collapse and failure feedback');
}'''.replace('HTML',json.dumps(html,ensure_ascii=False))
(ROOT / '.tmp').mkdir(exist_ok=True)
(ROOT / '.tmp/floating-browser-check.js').write_text(code,encoding='utf-8')
