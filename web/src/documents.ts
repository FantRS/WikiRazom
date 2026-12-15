import { unzipSync } from "fflate";

export const supported = ".docx,.pdf,.md,.markdown,.txt";
const tooLarge = "Документ завеликий. Для імпорту виберіть файл до 15 МБ і до 150 сторінок.";
function textOnly(value: string) {
    return value.replace(/([\\`*_{}[\]<>|~!#])/g, "\\$1").replace(/^(\s*\d+)\./gm,"$1\\.");
}

export type Media=Map<string,File>;
function word(bytes: Uint8Array, media?:Media) {
    let total=0;
    const paths=new Set<string>();
    let found = false;
    const parts=unzipSync(bytes,{filter:entry=>{
        if(entry.name!=="word/document.xml"){
            if(!media || !(entry.name==="word/_rels/document.xml.rels" || /^word\/media\/[\w.-]+\.(png|jpe?g|gif)$/i.test(entry.name)))return false;
            total+=entry.originalSize;
            if(total>24*1024*1024 || paths.size>=65 || paths.has(entry.name))throw Error(tooLarge);
            paths.add(entry.name);
            return true;
        }
        if(found || entry.originalSize>8_000_000)throw Error(tooLarge);
        found=true;
        return true;
    }});
    const source=parts["word/document.xml"];
    if(!source || source.length>8_000_000)throw Error("Відсутній текст документа Word.");
    const xml=new TextDecoder().decode(source);
    if(/<!DOCTYPE|<!ENTITY/i.test(xml))throw Error("Непідтримуваний XML.");
    const doc=new DOMParser().parseFromString(xml,"application/xml");
    const get=(el:Element | Document, name:string)=>Array.from(el.getElementsByTagNameNS("*",name));
    const body=get(doc,"body")[0];
    if(!body || doc.querySelector("parsererror"))throw Error("Некоректний документ Word.");
    const relations=new Map<string,string>();
    const rel=parts["word/_rels/document.xml.rels"];
    if(rel){
        const raw=new TextDecoder().decode(rel);
        if(/<!DOCTYPE|<!ENTITY/i.test(raw))throw Error("Непідтримуваний XML.");
        for(const r of get(new DOMParser().parseFromString(raw,"application/xml"),"Relationship")){
            if(r.getAttribute("TargetMode")!=="External" || r.getAttribute("Type")?.endsWith("/hyperlink"))relations.set(r.getAttribute("Id")??"",r.getAttribute("Target")??"");
        }
    }
    const image=(el:Element)=>{
        const target=relations.get(get(el,"blip")[0]?.getAttribute("r:embed")??"");
        if(!media || !target || !/^media\/[\w.-]+\.(png|jpe?g|gif)$/i.test(target))return "";
        const bytes=parts["word/"+target];
        if(!bytes)return "";
        const key="wrz-image-"+target.slice(6);
        media.set(key,new File([new Uint8Array(bytes)],target.slice(6),{type:/jpe?g$/i.test(target)?"image/jpeg":/gif$/i.test(target)?"image/gif":"image/png"}));
        return "\n\n![]("+key+")\n\n";
    };
    const paragraph=(el:Element)=>{
        const style=get(el,"pStyle")[0];
        const heading=/^heading([1-6])$/i.exec(style?.getAttribute("w:val") ?? "");
        const prefix=heading?"#".repeat(Number(heading[1]))+" ":get(el,"numPr").length?"- ":"";
        const content=get(el,"r").map(run=>{
            const drawing=get(run,"drawing").map(image).join("");
            const raw=Array.from(run.children).map(c=>c.localName==="t"?c.textContent:c.localName==="tab"?"    ":c.localName==="br"?"  \n":"").join("");
            const v=textOnly(raw);
            if(!raw.trim())return v+drawing;
            const on=(key:string)=>get(run,key).some(n=>!["0","false","off","none"].includes(n.getAttribute("w:val")??""));
            const m=(on("strike")?"~~":"")+(on("b")?"**":"")+(on("i")?"*":"");
            const link=run.parentElement?.localName==="hyperlink"?relations.get(run.parentElement.getAttribute("r:id")??""):undefined;
            const styled=v.replace(/^(\s*)(.*?)(\s*)$/s,(_,a,b,c)=>a+m+b+[...m].reverse().join("")+c);
            return (link && /^https?:\/\/[^\s()<>]+$/i.test(link)?"["+styled+"]("+link+")":styled)+drawing;
        }).join("");
        return prefix+content;
    };
    return Array.from(body.children).map(el=>{
        if(el.localName==="p")return paragraph(el);
        if(el.localName!=="tbl")return "";
        const rows=Array.from(el.children).filter(n=>n.localName==="tr").map(row=>
            Array.from(row.children).filter(n=>n.localName==="tc").flatMap(cell=>{
                const span=Math.min(30,Math.max(1,Number(get(cell,"gridSpan")[0]?.getAttribute("w:val"))||1));
                return [get(cell,"p").map(paragraph).join(" ").replace(/\n/g," "),...Array(span-1).fill("")];
            }));
        if(!rows[0]?.length)return "";
        rows.splice(1,0,rows[0].map(()=>"---"));
        return rows.map(row=>"| "+row.join(" | ")+" |").join("\n");
    }).filter(Boolean).join("\n\n");
}

export async function openPdf(bytes: Uint8Array<ArrayBuffer>) {
    const pdf=await import("pdfjs-dist");
    const {default:worker}=await import("pdfjs-dist/build/pdf.worker.min.mjs?url");
    pdf.GlobalWorkerOptions.workerSrc=worker;
    return pdf.getDocument({data:bytes, useWasm:false, isOffscreenCanvasSupported:false, maxImageSize:16000000}).promise;
}

export async function importText(file:File,media?:Media,progress?:(s:string)=>void) {
    if(file.size>15*1024*1024)throw Error(tooLarge);
    const bytes=new Uint8Array(await file.arrayBuffer());
    const ext=file.name.toLowerCase().split(".").pop();
    let result="";
    if(ext==="docx")result=word(bytes,media);
    else if(ext==="pdf"){
        const pdf=await openPdf(bytes);
        let worker:import("tesseract.js").Worker|undefined;
        try {
            if(pdf.numPages>150)throw Error(tooLarge);
            const pages:string[]=[];
            for(let i=1;i<=pdf.numPages;i++){
                const page=await pdf.getPage(i);
                const {items}=await page.getTextContent();
                let value=items.map(item=>"str" in item?item.str+(item.hasEOL?"\n":" "):"").join("").trim();
                if(!value){
                    progress?.("OCR · "+i+" / "+pdf.numPages);
                    worker??=await (await import("tesseract.js")).createWorker(["ukr","eng"],1,{
                        workerPath:location.origin+"/ocr/worker.min.js",workerBlobURL:false,
                        corePath:location.origin+"/ocr/core.js",langPath:location.origin+"/ocr",cacheMethod:"none"
                    });
                    const view=page.getViewport({scale:1});
                    const scale=Math.min(3,2600/Math.max(view.width,view.height));
                    const viewport=page.getViewport({scale});
                    const canvas=document.createElement("canvas");
                    canvas.width=Math.ceil(viewport.width);canvas.height=Math.ceil(viewport.height);
                    await page.render({canvas,viewport}).promise;
                    value=(await worker.recognize(canvas)).data.text.trim();
                    canvas.width=0;
                }
                pages.push(textOnly(value));
                page.cleanup();
            }
            result=pages.filter(Boolean).join("\n\n---\n\n");
        } finally { await worker?.terminate(); await pdf.loadingTask.destroy(); }
    } else if(ext==="txt"||ext==="md"||ext==="markdown"){
        const raw=new TextDecoder("utf-8",{fatal:true}).decode(bytes);
        result=ext==="txt"?textOnly(raw):raw;
    } else throw Error("Виберіть DOCX, PDF, Markdown або TXT.");
    if(!result.trim())throw Error("Текст не знайдено. Для сканів додайте оригінал як вкладення.");
    if(result.length>1000000)throw Error(tooLarge);
    return result.trim();
}
