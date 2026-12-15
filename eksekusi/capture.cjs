// Local, read-only capture of the approved offline prototype. Requires Playwright.
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { chromium } = require('playwright')
const output = path.resolve(process.argv[2] || 'bukti/prototype')
const pageURL = pathToFileURL(path.resolve(__dirname, '../prototype/index.html')).href
const pages = ['ringkasan','keuangan','target','produk','iklan','kontak','pipeline','broadcast','data','pengaturan']
const errors = []
async function run() {
  fs.mkdirSync(output, {recursive:true})
  const browser = await chromium.launch({ channel: process.env.NG_CHROME || undefined, args:['--window-size=1600,2200','--hide-scrollbars'] })
  try {
    for (const width of [1440,390]) {
      const page = await browser.newPage({ viewport: {width, height:width===390 ? 844 : 1120}, locale:'id-ID', timezoneId:'Asia/Jakarta', reducedMotion:'reduce' })
      page.on('pageerror', e => errors.push(e.message))
      await page.route(/^https?:/, route => {errors.push('External request');return route.abort()})
      await page.goto(pageURL)
      await page.evaluate(() => document.fonts.ready)
      const go = id => page.evaluate(id => go(id), id)
      const act = id => page.evaluate(id => action(id), id)
      const capture = async (id, fullPage = true) => {
        await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true)))))
        if (await page.evaluate(() => document.body.scrollWidth > innerWidth)) errors.push('Overflow '+width+' '+id)
        await page.screenshot({path:path.join(output,id+'-'+width+'.png'), fullPage, animations:'disabled'})
      }
      for (const name of pages) {
        await go(name)
        await capture(name)
      }
      await go('ringkasan')
      await act('editGoal')
      await page.fill('#goal','60000000')
      await capture('ubah-target',false)
      await act('close')
      await go('iklan')
      await act('ad:3')
      await capture('detail-iklan',false)
      await act('close')
      await go('pipeline')
      await act('simulate')
      await act('trial:2')
      await capture('izin-dicabut',false)
      await act('close')
      await go('broadcast')
      await act('draft')
      await capture('draf',false)
      await act('close')
      await act('toggleStale')
      await go('ringkasan')
      await page.evaluate(() => document.querySelector('#toast').className='')
      await capture('meta-tertunda')
      await page.close()
    }
    if (errors.length) throw Error(errors.join('\n'))
    console.log('OK • 30 captures, 0 network calls, 0 page errors')
  } finally {
    await browser.close()
  }
}
run().catch(e => { console.error(e); process.exitCode=1 })

