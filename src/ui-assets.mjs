import { readFileSync } from 'node:fs';

const files = new Map(['regular','bold'].map(weight => {
 const name='noto-sans-arabic-'+weight+'.woff';
 return [name,readFileSync(new URL('./assets/'+name,import.meta.url))];
}));
export const fontFamily='"Commerce Persian", "Noto Sans Arabic", Tahoma, system-ui, sans-serif';
export function fontFaceCss(prefix='/assets/'){
 return ['regular','bold'].map((weight,i)=>`@font-face{font-family:"Commerce Persian";src:url("${prefix}noto-sans-arabic-${weight}.woff") format("woff");font-style:normal;font-weight:${i?700:400};font-display:swap}`).join('');
}
export function serveUiFont(res,path,prefix='/assets/'){
 if(!path.startsWith(prefix))return false;
 const bytes=files.get(path.slice(prefix.length));
 if(!bytes)return false;
 res.writeHead(200,{'Content-Type':'font/woff','Content-Length':bytes.length,'Cache-Control':'public,max-age=86400','X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'same-origin'});
 res.end(bytes);return true;
}
