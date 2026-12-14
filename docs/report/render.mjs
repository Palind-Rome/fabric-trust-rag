// Run with marked, playwright-core and a local Chromium executable.
import { readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import path from 'node:path'
const require = createRequire(import.meta.url)
const {marked} = await import(pathToFileURL(require.resolve('marked')))
const {chromium} = require('playwright-core')
process.chdir(fileURLToPath(new URL('.',import.meta.url)))
const md = await readFile('README.md','utf8')
let article = marked.parse(md)
for(const [,src] of article.matchAll(/src="([^"]+\.png)"/g)){
  article=article.replace('src="'+src+'"','src="data:image/png;base64,'+(await readFile(src)).toString('base64')+'"')
}
article=article.replace(/href="([^"]+)"/g,(_,src)=>{
  if(src.startsWith('https://'))return 'href="'+src+'"'
  return 'href="https://github.com/Palind-Rome/fabric-trust-rag/blob/main/'+path.relative('../..',path.resolve(src))+'"'
})
const styles=`
@page{size:A4}
body{margin:0;color:black;background:white;font:11pt/1.69 "Times New Roman","Noto Serif CJK SC",serif;text-align:justify}
h1,h2,h3{font-weight:700;break-after:avoid;line-height:1.45;margin:11pt 0 5pt}
h1{text-align:center;font-size:18pt;margin-top:0;text-wrap:balance}
h1+p,.equation{text-align:center;text-indent:0}
h2{font-size:15pt} h3{font-size:12pt}
p{margin:5pt 0;text-indent:2em;orphans:2;widows:2}
a{color:black;text-decoration:none}code{font-size:9pt;overflow-wrap:anywhere}
ol{padding-left:21pt;margin:6pt 0}li{margin-bottom:4pt;break-inside:avoid}
figure{margin:10pt 0;break-inside:avoid}
img{display:block;max-width:100%;max-height:224pt;margin:0 auto}
figcaption,.caption{font-size:10pt;text-align:center;text-indent:0;margin:6pt auto 4pt}
.caption{break-after:avoid}
table{border-collapse:collapse;border-block:1.2pt solid black;width:100%;text-align:center;font-size:9.5pt;line-height:1.4;break-inside:avoid;margin-bottom:8pt}
th{border-bottom:.6pt solid black}td,th{padding:3pt 3pt}
.references{font-size:10pt;line-height:1.48;text-align:left}
img[alt^="图 1"]{max-height:159pt}
img[alt^="图 4"],img[alt^="图 8"]{max-height:184pt}
`
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH})
try{
 const p=await browser.newPage()
 await p.setContent('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><style>'+styles+'</style><body>'+article+'</body></html>')
 await p.evaluate(async()=>{
   for(const img of document.images){
     await img.decode()
     const fig=document.createElement('figure'), cap=document.createElement('figcaption')
     cap.textContent=img.alt
     img.parentElement.replaceWith(fig)
     fig.append(img,cap)
   }
   for(const para of document.querySelectorAll('p')){
     if(/^表 \d/.test(para.innerText))para.className='caption'
     if(/^(S\(d,|关键词)/.test(para.innerText))para.style.textIndent='0'
     if(para.innerText.startsWith('S(d,'))para.className='equation'
   }
   for(const e of document.querySelectorAll('h2,h3')){
     if(/^(2　|4　|4\.3　|5　|5\.[2345]　|6　)/.test(e.innerText))e.style.breakBefore='page'
   }
   document.querySelector('ol:last-child').className='references'
   await document.fonts.ready
 })
 if(process.env.REPORT_HTML)await writeFile(process.env.REPORT_HTML,await p.content())
 await p.pdf({path:'Fabric-Trust-RAG.pdf',format:'A4',printBackground:true,displayHeaderFooter:true,headerTemplate:'<span></span>',footerTemplate:'<div style="width:100%;text-align:center;font:11px serif;color:black">—　<span class="pageNumber"></span>　—</div>',margin:{top:'19mm',bottom:'19mm',left:'22mm',right:'22mm'}})
}finally{await browser.close()}
