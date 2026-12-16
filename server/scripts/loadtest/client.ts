import { runStep, type StepPlan } from "./scenarios.js";

// Синтетичні облікові дані передаємо лише через IPC.
process.once("message", async (plan: StepPlan) => {
    let sent = 0;
    const flush = () => {
        if (sent < plan.sink.length) {
            process.send!({ samples: plan.sink.slice(sent) });
            sent = plan.sink.length;
        }
    };
    const timer = setInterval(flush, 100);
    try {
        const { samples, ...result } = await runStep(plan, {
            onWindowStart: start => process.send!({ start }),
            onWindowEnd: end => process.send!({ end }),
        });
        flush();
        process.send!({ result }, () => process.exit(0));
    } finally {
        clearInterval(timer);
    }
});
