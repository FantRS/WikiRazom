import { useText } from "../settings/SettingsProvider";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { Button, Group, Loader, Modal, Stack, Text } from "@mantine/core";
import type { AttachmentDto } from "../api";
import type { PDFDocumentProxy } from "pdfjs-dist";

const PreviewText=lazy(()=>import("./PreviewText").then(m=>({default:m.PreviewText})));

export function DocumentPreview({file,close}:{file:AttachmentDto;close:()=>void}){
    const ui=useText();
    const [pdf,setPdf]=useState<PDFDocumentProxy>();
    const [text,setText]=useState("");
    const [error,setError]=useState(false);
    const [number,setNumber]=useState(1);
    const canvas=useRef<HTMLCanvasElement>(null);
    useEffect(()=>{
        const controller=new AbortController();
        let document:PDFDocumentProxy|undefined;
        void (async()=>{
            if(file.sizeBytes>15*1024*1024)throw Error();
            const response=await fetch(file.url,{signal:controller.signal,cache:"no-store",redirect:"error"});
            if(!response.ok)throw Error();
            const blob=await response.blob();
            const {openPdf,importText}=await import("../documents");
            if(file.fileName.toLowerCase().endsWith(".pdf")){
                document=await openPdf(new Uint8Array(await blob.arrayBuffer()));
                if(controller.signal.aborted)await document.loadingTask.destroy();
                else setPdf(document);
            }else{
                const content=await importText(new File([blob],file.fileName));
                if(!controller.signal.aborted)setText(content);
            }
        })().catch(()=>{if(!controller.signal.aborted)setError(true);});
        return ()=>{controller.abort();void document?.loadingTask.destroy();};
    },[file]);
    useEffect(()=>{
        if(!pdf||!canvas.current)return;
        let active=true;
        let cancel=()=>{};
        const target=canvas.current;
        void pdf.getPage(number).then(async page=>{
            if(!active)return;
            const base=page.getViewport({scale:1});
            const viewport=page.getViewport({scale:Math.min(2,1600/base.width,2200/base.height)});
            target.width=viewport.width;
            target.height=viewport.height;
            const task=page.render({viewport,canvas:target});
            cancel=()=>task.cancel();
            await task.promise;
            page.cleanup();
        }).catch(()=>{if(active)setError(true);});
        return ()=>{active=false;cancel();};
    },[number,pdf]);
    return <Modal size="xl" opened onClose={close} title={file.fileName}>
        <Stack>
            <Group justify="space-between">
                <Button component="a" variant="light" href={file.url} download={file.fileName}>{ui("Завантажити оригінал","Download original")}</Button>
                {pdf && <Group gap="xs">
                    <Button variant="default" disabled={number===1} onClick={()=>setNumber(number-1)}>{ui("Назад","Back")}</Button>
                    <Text>{number} / {pdf.numPages}</Text>
                    <Button variant="default" disabled={number>=pdf.numPages} onClick={()=>setNumber(number+1)}>{ui("Далі","Next")}</Button>
                </Group>}
            </Group>
            {error?<Text>Попередній перегляд недоступний. Завантажте оригінал.</Text>:pdf?
                <canvas ref={canvas} style={{width:"100%",height:"auto"}}/>:text?
                <><Text size="xs" c="dimmed">Текстовий перегляд без оригінальної верстки</Text>
                <Suspense fallback={<Loader/>}><PreviewText text={text}/></Suspense></>:<Loader/>}
        </Stack>
    </Modal>;
}