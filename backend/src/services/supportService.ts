import { UserRole } from '@prisma/client';
import { prisma } from '../config/prisma';
import { env } from '../config/env';
import { logger } from '../config/logger';
import { AuthUser } from '../types';
import { ForbiddenError, NotFoundError } from '../utils/errors';
import {
  classify_delay_reason,
  executeSupportTool,
  get_order_status,
  get_order_tracking,
  SUPPORT_TOOL_DEFINITIONS,
} from './supportTools';

interface SupportAskResult {
  order_id: string;
  answer: string;
  mode: 'ai_tool_calling' | 'deterministic_fallback';
  tools_used: string[];
  data: {
    status: Awaited<ReturnType<typeof get_order_status>>;
    tracking: Awaited<ReturnType<typeof get_order_tracking>>;
    delay: Awaited<ReturnType<typeof classify_delay_reason>>;
  };
}

function buildDeterministicAnswer(
  question: string,
  status: Awaited<ReturnType<typeof get_order_status>>,
  tracking: Awaited<ReturnType<typeof get_order_tracking>>,
  delay: Awaited<ReturnType<typeof classify_delay_reason>>
): string {
  const q = question.toLowerCase();
  const parts: string[] = [];

  if (!status.found) {
    return 'I could not find this order in our records.';
  }

  parts.push(
    `Order ${status.order_id} from ${status.restaurant_name} is currently **${status.status}** (payment status: **${status.payment_status}**, total: ₹${status.total}).`
  );

  if (q.includes('where') || q.includes('track') || q.includes('rider') || q.includes('location') || q.includes('when') || q.includes('eta') || q.includes('arrive')) {
    if (!tracking.available) {
      parts.push(`Live tracking is not currently available: ${tracking.reason}.`);
    } else if (tracking.location_fresh) {
      parts.push(
        `Rider ${tracking.rider_id} was last seen at (${tracking.latitude?.toFixed(5)}, ${tracking.longitude?.toFixed(5)}) ${tracking.location_age_seconds}s ago, about ${tracking.distance_km} km away. Estimated arrival: **${tracking.eta_minutes} minutes**.`
      );
    } else {
      parts.push(
        `The assigned rider's last recorded location was (${tracking.latitude?.toFixed(5)}, ${tracking.longitude?.toFixed(5)}) ${tracking.location_age_seconds}s ago, which is stale. I cannot provide a reliable live ETA until a new location update arrives.`
      );
    }
  }

  if (q.includes('late') || q.includes('delay') || q.includes('why') || q.includes('slow')) {
    parts.push(`Delay analysis: **${delay.reason}** (confidence: ${delay.confidence}). ${delay.facts.join(' ')}`);
    if (delay.note) {
      parts.push(delay.note);
    }
  }

  if (parts.length === 1) {
    if (tracking.available && tracking.location_fresh && tracking.eta_minutes !== null) {
      parts.push(`Current ETA is ${tracking.eta_minutes} minutes based on the latest rider location.`);
    } else if (!tracking.available) {
      parts.push(tracking.reason ?? 'Tracking coordinates are not yet available.');
    }
  }

  return parts.join(' ');
}

interface OpenAIMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_call_id?: string;
  tool_calls?: Array<{
    id: string;
    type: 'function';
    function: { name: string; arguments: string };
  }>;
}

export async function askSupport(
  orderId: string,
  question: string,
  user: AuthUser
): Promise<SupportAskResult> {
  // Enforce strict ownership BEFORE invoking AI or tools
  const order = await prisma.order.findUnique({
    where: { id: orderId },
    select: { id: true, customerId: true },
  });

  if (!order) {
    throw new NotFoundError('Order not found', 'ORDER_NOT_FOUND');
  }

  if (user.role !== UserRole.ADMIN && order.customerId !== user.userId) {
    throw new ForbiddenError(
      'You can only ask support about your own orders',
      'ORDER_ACCESS_DENIED'
    );
  }

  // Always collect ground-truth snapshots from the exact 3 required tools
  const [statusData, trackingData, delayData] = await Promise.all([
    get_order_status({ orderId }),
    get_order_tracking({ orderId }),
    classify_delay_reason({ orderId }),
  ]);

  // If no AI key is configured, transparently use deterministic fallback backed by the same tools
  if (!env.AI_API_KEY) {
    return {
      order_id: orderId,
      answer: buildDeterministicAnswer(question, statusData, trackingData, delayData),
      mode: 'deterministic_fallback',
      tools_used: ['get_order_status', 'get_order_tracking', 'classify_delay_reason'],
      data: {
        status: statusData,
        tracking: trackingData,
        delay: delayData,
      },
    };
  }

  // OpenAI-compatible tool-calling loop with strict scoping to the verified orderId
  const toolsUsed = new Set<string>();
  const messages: OpenAIMessage[] = [
    {
      role: 'system',
      content:
        'You are Tomato Live customer support. Answer strictly using facts returned by the provided tools. Never invent order status, rider coordinates, ETA, or delay causes. If data is unavailable or stale, state that clearly. Only discuss the authorized order ID provided.',
    },
    {
      role: 'user',
      content: `Order ID: ${orderId}\nCustomer Question: ${question}`,
    },
  ];

  const baseUrl = env.AI_BASE_URL.replace(/\/+$/, '');
  const endpoint = `${baseUrl}/chat/completions`;

  try {
    for (let step = 0; step < 4; step++) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), env.AI_REQUEST_TIMEOUT_MS);

      let response: Response;
      try {
        response = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${env.AI_API_KEY}`,
          },
          body: JSON.stringify({
            model: env.AI_MODEL,
            messages,
            tools: SUPPORT_TOOL_DEFINITIONS,
            tool_choice: 'auto',
            temperature: 0.1,
          }),
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timeout);
      }

      if (!response.ok) {
        throw new Error(`AI provider returned HTTP ${response.status}`);
      }

      const json = (await response.json()) as {
        choices?: Array<{ message?: OpenAIMessage }>;
      };
      const assistantMessage = json.choices?.[0]?.message;
      if (!assistantMessage) {
        throw new Error('AI provider returned empty message');
      }

      if (!assistantMessage.tool_calls || assistantMessage.tool_calls.length === 0) {
        return {
          order_id: orderId,
          answer: assistantMessage.content?.trim() ||
            buildDeterministicAnswer(question, statusData, trackingData, delayData),
          mode: 'ai_tool_calling',
          tools_used: Array.from(toolsUsed),
          data: {
            status: statusData,
            tracking: trackingData,
            delay: delayData,
          },
        };
      }

      messages.push({
        role: 'assistant',
        content: assistantMessage.content ?? null,
        tool_calls: assistantMessage.tool_calls,
      });

      for (const call of assistantMessage.tool_calls) {
        const name = call.function.name;
        toolsUsed.add(name);
        // Force server-verified orderId so prompt injection can NEVER query another customer's order!
        const toolResult = await executeSupportTool(name, orderId);
        messages.push({
          role: 'tool',
          tool_call_id: call.id,
          content: JSON.stringify(toolResult),
        });
      }
    }
  } catch (err) {
    logger.warn(
      { orderId, err: (err as Error).message },
      'AI provider call failed; using deterministic real-data fallback'
    );
  }

  return {
    order_id: orderId,
    answer: buildDeterministicAnswer(question, statusData, trackingData, delayData),
    mode: 'deterministic_fallback',
    tools_used: ['get_order_status', 'get_order_tracking', 'classify_delay_reason'],
    data: {
      status: statusData,
      tracking: trackingData,
      delay: delayData,
    },
  };
}
