from pathlib import Path
import base64,json,re
root=Path(__file__).resolve().parents[1]
def read(p):return (root/p).read_text()
def font(m):
 name=m[1]
 if 'fraunces' in name: f='fraunces.ttf'
 else:f='dm-'+name.split('EwA')[-1]
 return 'url(data:font/ttf;base64,'+base64.b64encode((root/'assets'/f).read_bytes()).decode()+')'
fonts=re.sub(r'url\((https:[^\)]+)\)',font,read('assets/font-source.css'))
js='\n'.join(read('src/'+s+'.js') for s in ['app','pages','editor','events'])
json_data=json.dumps(json.loads(read('data/demo.json')),ensure_ascii=False,separators=(',',':')).replace('</','<\\/')
text="""<!doctype html><html lang="id"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#064d41"><title>NgajiGaes · Dashboard</title>
<style>"""+fonts+read('src/theme.css')+"""</style></head><body>
<aside id="side"></aside><div id="veil"></div><div class="shell"><header id="header"></header><main id="main"></main></div>
<dialog id="dialog"></dialog><div role="status" id="toast"></div>
<script>const DB="""+json_data+',icons='+read('assets/icons.json')+';\n'+js+'\n</script></body></html>'
(root/'index.html').write_text(text)
print('Standalone:',len(text))
