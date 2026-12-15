import { unzipSync } from "fflate";

export const supported = ".docx,.pdf,.md,.markdown,.txt";
const tooLarge = "Документ завеликий. Для імпорту виберіть файл до 15 МБ і до 150 сторінок.";
function textOnly(value: string) {
    return value.replace(/([\\`*_{}[\]<>|~!#])/g, "\\$1").replace(/^(\s*\d+)\./gm,"$1\\.");
}

function word(bytes: Uint8Array) {
    let found = false;
    const parts=unzipSync(bytes,{filter:entry=>{
        if(entry.name!=="word/document.xml")return false;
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
    const text=(el:Element)=>get(el,"t").map(n=>n.textContent).join("");
    const paragraph=(el:Element)=>{
        const style=get(el,"pStyle")[0];
        const heading=/^heading([1-6])$/i.exec(style?.getAttribute("w:val") ?? "");
        const prefix=heading?"#".repeat(Number(heading[1]))+" ":get(el,"numPr").length?"- ":"";
        const content=get(el,"r").map(run=>{
            const raw=Array.from(run.children).map(c=>c.localName==="t"?c.textContent:c.localName==="tab"?"    ":c.localName==="br"?"  \n":"").join("");
            const v=textOnly(raw);
            if(!raw.trim())return v;
            const m=(get(run,"b").length?"**":"")+(get(run,"i").length?"*":"");
            return m+v+m;
        }).join("");
        return prefix+content;
    };
    return Array.from(body.children).map(el=>{
        if(el.localName==="p")return paragraph(el);
        if(el.localName!=="tbl")return "";
        const rows=Array.from(el.children).filter(n=>n.localName==="tr").map(row=>
            Array.from(row.children).filter(n=>n.localName==="tc").map(cell=>textOnly(text(cell))));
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

export async function importText(file:File) {
    if(file.size>15*1024*1024)throw Error(tooLarge);
    const bytes=new Uint8Array(await file.arrayBuffer());
    const ext=file.name.toLowerCase().split(".").pop();
    let result="";
    if(ext==="docx")result=word(bytes);
    else if(ext==="pdf"){
        const pdf=await openPdf(bytes);
        try {
            if(pdf.numPages>150)throw Error(tooLarge);
            const pages:string[]=[];
            for(let i=1;i<=pdf.numPages;i++){
                const page=await pdf.getPage(i);
                const {items}=await page.getTextContent();
                pages.push(textOnly(items.map(item=>"str" in item?item.str+(item.hasEOL?"\n":" "):"").join("").trim()));
                page.cleanup();
            }
            result=pages.filter(Boolean).join("\n\n---\n\n");
        } finally { await pdf.loadingTask.destroy(); }
    } else if(ext==="txt"||ext==="md"||ext==="markdown"){
        const raw=new TextDecoder("utf-8",{fatal:true}).decode(bytes);
        result=ext==="txt"?textOnly(raw):raw;
    } else throw Error("Виберіть DOCX, PDF, Markdown або TXT.");
    if(!result.trim())throw Error("Текст не знайдено. Для сканів додайте оригінал як вкладення.");
    if(result.length>1000000)throw Error(tooLarge);
    return result.trim();
}
