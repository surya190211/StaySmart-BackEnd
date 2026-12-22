import { env, isPlaceholderCredential } from '../src/config/env.js';
import { verifyActiveLlmConnection, getAiCapabilities } from '../src/ai/aiProvider.js';
import { aiService } from '../src/ai/aiService.js';

async function main() {
  const hasGemini = !isPlaceholderCredential(env.geminiApiKey);
  const hasOpenai = !isPlaceholderCredential(env.openaiApiKey);

  if (env.aiProvider === 'none' || (!hasGemini && !hasOpenai)) {
    console.log(
      '[StaySmart Live LLM Smoke] SKIPPED: AI_PROVIDER is set to none or neither GEMINI_API_KEY nor OPENAI_API_KEY is configured in backend/.env.'
    );
    console.log(JSON.stringify(getAiCapabilities(), null, 2));
    process.exit(0);
  }

  console.log(`[StaySmart Live LLM Smoke] Verifying active LLM provider: ${env.aiProvider}`);
  const verify = await verifyActiveLlmConnection();
  console.log('Verification result:', JSON.stringify(verify, null, 2));

  if (!verify.operational) {
    console.error('[StaySmart Live LLM Smoke] Live LLM connection failed.');
    process.exit(1);
  }

  const parsed = await aiService.extractRequirements(
    'Find a peaceful heritage hotel in Jaipur under ₹5,000 per night with breakfast for 2 adults'
  );
  console.log(
    'Extracted requirements sample:',
    JSON.stringify(
      {
        providerUsed: parsed.providerUsed,
        isFallback: parsed.isFallback,
        destination: parsed.extractedRequirements.destination,
        maxNightlyBudgetInr: parsed.extractedRequirements.maxNightlyBudgetInr,
        mealPlan: parsed.extractedRequirements.mealPlan,
      },
      null,
      2
    )
  );
}

main().catch((err) => {
  console.error('[StaySmart Live LLM Smoke] Error:', err.message);
  process.exit(1);
});
