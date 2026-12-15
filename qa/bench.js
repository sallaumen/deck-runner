import {spawn} from "node:child_process";
import {once} from "node:events";
import {createInterface} from "node:readline";
import {fileURLToPath} from "node:url";
import {webkit} from "playwright";

// One isolated station per scenario, with the same assets as the local preview.
export async function station(check) {
  const script = fileURLToPath(new URL("../scripts/preview.py", import.meta.url));
  const service = spawn("python3", ["-u", script, "--port", "0"], {stdio:["ignore","pipe","inherit"]});
  const output = createInterface({input:service.stdout});
  let browser, context;
  try {
    const [line] = await once(output, "line", {signal:AbortSignal.timeout(8000)});
    const url = new URL(line.match(/http:\/\/\S+/)[0]);
    url.searchParams.set("station","1");
    browser = await webkit.launch();
    context = await browser.newContext({viewport:{width:800,height:500},hasTouch:true,reducedMotion:"reduce"});
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on("pageerror", e=>errors.push(e));
    const state = await (await page.request.get(url.origin+"/api/status")).json();
    await page.route("**/api/status",r=>r.fulfill({json:state}));
    const open = async () => {
      await page.goto(url.href);
      await page.waitForFunction(()=>data?.alive);
      await page.evaluate(()=>document.fonts.ready);
    };
    await check(page,state,open);
    if (errors.length) throw errors[0];
  } finally {
    try { await context?.close(); } finally {
      try { await browser?.close(); } finally {
        output.close();
        service.kill();
      }
    }
  }
}
