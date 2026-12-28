import {createServer} from "node:http";const o=new Map();
createServer((q,r)=>{const k=q.url;if(q.method==="PUT"){const c=[];q.on("data",d=>c.push(d));q.on("end",()=>{o.set(k,Buffer.concat(c));r.end()})}
else{const d=o.get(k);if(!d)return r.writeHead(404).end();const m=/bytes=(\d+)-(\d*)/.exec(q.headers.range??"");if(!m)return r.writeHead(200,{"content-length":d.length}).end(d);
const a=+m[1],b=m[2]?+m[2]:d.length-1;r.writeHead(206,{"content-length":b-a+1,"content-range":`bytes ${a}-${b}/${d.length}`}).end(d.subarray(a,b+1))}}).listen(8797+100);
