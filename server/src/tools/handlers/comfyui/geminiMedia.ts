import fs from 'node:fs';
import path from 'node:path';
import { getPathsConfig } from '../../../core/pathsConfig.js';
import type { BuiltinToolResult, ToolExec, ToolExecutionContext } from '../types.js';

export function cleanEnhancedPrompt(rawOutput: string): string {
  let cleaned = rawOutput.trim();
  const fenceMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch) {
    cleaned = fenceMatch[1].trim();
  }
  if (cleaned.startsWith('{')) {
    try {
      const parsed = JSON.parse(cleaned);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const keys = Object.keys(parsed);
        if (keys.length === 1 && typeof parsed.caption === 'string') {
          return parsed.caption.trim();
        }
        if (typeof parsed.expanded_caption === 'string' && parsed.expanded_caption.trim().length > 0) {
          return parsed.expanded_caption.trim();
        }
        if (parsed.summary && Array.isArray(parsed.items)) {
          return JSON.stringify(parsed, null, 2);
        }
      }
    } catch {
      const captionMatch = cleaned.match(/^\{\s*"caption"\s*:\s*"([\s\S]*)"\s*\}\s*$/);
      if (captionMatch) {
        return captionMatch[1].replace(/\\"/g, '"').replace(/\\n/g, '\n').trim();
      }
    }
  }
  return cleaned;
}

export function readBrainProviderConfig(): {
  provider: 'strata' | 'google_ai_studio';
  googleApiKey: string;
} {
  const { runtimeDir } = getPathsConfig();
  let provider: 'strata' | 'google_ai_studio' = 'strata';
  let fileKey = '';
  try {
    const cfgPath = path.join(runtimeDir, 'brain-provider.json');
    if (fs.existsSync(cfgPath)) {
      const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf-8'));
      if (parsed?.provider === 'google_ai_studio') provider = 'google_ai_studio';
      if (typeof parsed?.googleApiKey === 'string') fileKey = parsed.googleApiKey.trim();
    }
  } catch {}
  const googleApiKey =
    fileKey ||
    process.env.GEMINI_API_KEY?.trim() ||
    process.env.GOOGLE_API_KEY?.trim() ||
    '';
  return { provider, googleApiKey };
}

export async function enhancePromptWithGemini(
  systemPrompt: string,
  userPrompt: string,
  apiKey: string,
  abortSignal?: AbortSignal
): Promise<string> {
  const candidates = ['gemini-3.8-flash', 'gemini-4-hydrogen'];
  for (const model of candidates) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 35000);
    const onAbort = () => controller.abort();
    abortSignal?.addEventListener('abort', onAbort, { once: true });
    try {
      const res = await fetch(
        'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify({
            model,
            messages: [
              { role: 'system', content: systemPrompt },
              { role: 'user', content: userPrompt },
            ],
            max_tokens: 1500,
            temperature: 0.6,
          }),
          signal: controller.signal,
        }
      );
      if (!res.ok) continue;
      const data: any = await res.json();
      const content = data?.choices?.[0]?.message?.content;
      if (typeof content === 'string' && content.trim().length > 10) {
        return cleanEnhancedPrompt(content);
      }
    } catch {
      if (abortSignal?.aborted) break;
    } finally {
      clearTimeout(timer);
      abortSignal?.removeEventListener('abort', onAbort);
    }
  }
  return userPrompt;
}

export interface ThreadMediaLayer {
  id: string;
  index: number;
  name: string;
  apiUrl: string;
  localPath: string;
  mimeType: string;
}

export interface ThreadMediaState {
  localPath: string;
  apiUrl: string;
  interactionId?: string;
  layers?: ThreadMediaLayer[];
  updatedAt: number;
}

const threadMediaMemory = new Map<string, ThreadMediaState>();

export function getLastThreadMedia(threadId?: string): ThreadMediaState | undefined {
  if (!threadId) return undefined;
  return threadMediaMemory.get(threadId);
}

export function setLastThreadMedia(threadId: string | undefined, state: ThreadMediaState): void {
  if (!threadId) return;
  threadMediaMemory.set(threadId, state);
}

export function resolveMcpOrWorkspaceImagePath(
  rawPath: string | undefined,
  workspaceRoot: string,
  execResolve: (w: string, p?: string) => string
): string | null {
  if (!rawPath || typeof rawPath !== 'string' || !rawPath.trim()) return null;
  const trimmed = rawPath.trim();
  const cleanUrl = trimmed.split('?')[0];
  const mcpIdx = cleanUrl.toLowerCase().indexOf('/api/mcp-outputs/');
  if (mcpIdx !== -1) {
    const fileName = path.basename(cleanUrl.slice(mcpIdx + '/api/mcp-outputs/'.length));
    if (fileName) {
      const candidate = path.join(getPathsConfig().mcpOutputsDir, fileName);
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  const resolved = execResolve(workspaceRoot, trimmed);
  return fs.existsSync(resolved) ? resolved : null;
}

const MODIFICATION_INTENT_RE =
  /\b(change|modify|edit|adjust|fix|replace|swap|remove|delete|add|put|turn|recolor|darker|lighter|brighter|warmer|cooler|bigger|smaller|move|shift|keep|same|transparent|background|layer|layers|split|extract|cutout|upscale|vector|svg|make (?:the|it|him|her|this))\b/i;
const FRESH_IMAGE_INTENT_RE =
  /\b(brand new|from scratch|new image|different image|start over|unrelated|instead draw a new)\b/i;

function inferImageMimeFromPath(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  return 'image/png';
}

function collectGeneratedImagesFromResponse(
  data: any,
  mediaType: 'image' | 'video'
): Array<{ data: string; mimeType?: string }> {
  const seen = new Set<string>();
  const collected: Array<{ data: string; mimeType?: string }> = [];

  const pushItem = (rawData?: unknown, mime?: unknown) => {
    if (typeof rawData !== 'string' || rawData.length < 32) return;
    const head = rawData.slice(0, 96) + ':' + rawData.length;
    if (seen.has(head)) return;
    seen.add(head);
    collected.push({
      data: rawData,
      mimeType: typeof mime === 'string' && mime ? mime : undefined,
    });
  };

  if (mediaType === 'video') {
    pushItem(data?.output_video?.data, data?.output_video?.mime_type);
  } else {
    pushItem(data?.output_image?.data, data?.output_image?.mime_type);
  }

  const scanItems = (items: any[]) => {
    for (const item of items) {
      if (!item || typeof item !== 'object') continue;
      if (item.type === mediaType && typeof item.data === 'string') {
        pushItem(item.data, item.mime_type);
      } else if (item.inline_data?.data) {
        pushItem(item.inline_data.data, item.inline_data.mime_type);
      } else if (item.inlineData?.data) {
        pushItem(item.inlineData.data, item.inlineData.mimeType);
      }
    }
  };

  if (Array.isArray(data?.steps)) {
    for (const st of data.steps) {
      if (st?.type && st.type !== 'model_output') continue;
      if (Array.isArray(st?.content)) scanItems(st.content);
    }
  }
  if (Array.isArray(data?.outputs)) {
    scanItems(data.outputs);
  }
  if (Array.isArray(data?.candidates)) {
    for (const cand of data.candidates) {
      if (Array.isArray(cand?.content?.parts)) scanItems(cand.content.parts);
    }
  }

  return collected;
}

function extractSvgFromResponse(data: any): string | null {
  const texts: string[] = [];
  if (typeof data?.output_text === 'string') texts.push(data.output_text);
  const collectText = (items: any[]) => {
    for (const item of items) {
      if (typeof item?.text === 'string') texts.push(item.text);
      if (
        (item?.mime_type === 'image/svg+xml' || item?.mimeType === 'image/svg+xml') &&
        typeof item?.data === 'string'
      ) {
        try {
          texts.push(Buffer.from(item.data, 'base64').toString('utf-8'));
        } catch {}
      }
    }
  };
  if (Array.isArray(data?.steps)) {
    for (const st of data.steps) {
      if (Array.isArray(st?.content)) collectText(st.content);
    }
  }
  if (Array.isArray(data?.outputs)) collectText(data.outputs);

  for (const t of texts) {
    const match = t.match(/<svg[\s\S]*?<\/svg>/i);
    if (match) return match[0];
  }
  return null;
}

export async function executeGeminiMediaAction(
  action: 'gemini_image' | 'gemini_video',
  args: Record<string, any>,
  ctx: ToolExecutionContext,
  exec: ToolExec,
  startMs: number
): Promise<BuiltinToolResult> {
  const providerCfg = readBrainProviderConfig();
  const apiKey = providerCfg.googleApiKey;
  if (!apiKey) {
    return {
      stdout: '',
      stderr:
        'Google AI Studio API key is not configured. Open Settings -> Brain Inference Provider and save your Gemini API key (or set GEMINI_API_KEY) to use gemini_image / gemini_video.',
      exitCode: 1,
      durationMs: Math.round(performance.now() - startMs),
    };
  }

  const isVideo = action === 'gemini_video';
  const rawPrompt = String(args.prompt || '').trim();
  const lastMedia = getLastThreadMedia(ctx.threadId);
  const rawEditMode = String(args.edit_mode || 'auto').toLowerCase().trim();

  let effectiveMode: 'new' | 'edit' | 'remove_bg' | 'split_layers' | 'vector_svg' | 'upscale' = 'new';
  if (args.output_svg === true || rawEditMode === 'vector_svg') {
    effectiveMode = 'vector_svg';
  } else if (args.split_layers === true || rawEditMode === 'split_layers') {
    effectiveMode = 'split_layers';
  } else if (rawEditMode === 'remove_bg') {
    effectiveMode = 'remove_bg';
  } else if (rawEditMode === 'upscale') {
    effectiveMode = 'upscale';
  } else if (rawEditMode === 'edit') {
    effectiveMode = 'edit';
  } else if (rawEditMode === 'new') {
    effectiveMode = 'new';
  } else if (!isVideo) {
    // edit_mode === 'auto': default to strict in-place edit whenever an image or modification intent exists
    const hasExplicitRef = Boolean(
      args.input_image || args.input_image_base64 || args.mask_base64 || args.mask_image || args.previous_interaction_id
    );
    const hasImplicitMod =
      Boolean(lastMedia?.localPath) &&
      MODIFICATION_INTENT_RE.test(rawPrompt) &&
      !FRESH_IMAGE_INTENT_RE.test(rawPrompt);
    if (hasExplicitRef || hasImplicitMod) {
      effectiveMode = 'edit';
    }
  }

  // Resolve base image for edit/split/remove_bg/upscale/vector_svg
  let refImageBase64: string | undefined =
    typeof args.input_image_base64 === 'string' && args.input_image_base64.trim()
      ? args.input_image_base64.trim().replace(/^data:image\/[a-zA-Z+]+;base64,/, '')
      : undefined;
  let refImageMime: string =
    typeof args.input_image_mime === 'string' && args.input_image_mime.trim()
      ? args.input_image_mime.trim()
      : 'image/png';
  let resolvedImgPath: string | null = null;

  if (!refImageBase64) {
    if (typeof args.input_image === 'string' && args.input_image.trim()) {
      resolvedImgPath = resolveMcpOrWorkspaceImagePath(
        args.input_image,
        ctx.workspaceRoot,
        exec.resolveSafePath
      );
      if (!resolvedImgPath) {
        return {
          stdout: '',
          stderr: `Reference input image not found: ${args.input_image}`,
          exitCode: 1,
          durationMs: Math.round(performance.now() - startMs),
        };
      }
      refImageBase64 = fs.readFileSync(resolvedImgPath).toString('base64');
      refImageMime = inferImageMimeFromPath(resolvedImgPath);
    } else if (
      effectiveMode !== 'new' &&
      lastMedia?.localPath &&
      fs.existsSync(lastMedia.localPath)
    ) {
      resolvedImgPath = lastMedia.localPath;
      refImageBase64 = fs.readFileSync(resolvedImgPath).toString('base64');
      refImageMime = inferImageMimeFromPath(resolvedImgPath);
    }
  }

  // Resolve optional binary mask PNG (white = edit zone, black = frozen)
  let maskBase64: string | undefined =
    typeof args.mask_base64 === 'string' && args.mask_base64.trim()
      ? args.mask_base64.trim().replace(/^data:image\/[a-zA-Z+]+;base64,/, '')
      : undefined;
  if (!maskBase64 && typeof args.mask_image === 'string' && args.mask_image.trim()) {
    const resolvedMask = resolveMcpOrWorkspaceImagePath(
      args.mask_image,
      ctx.workspaceRoot,
      exec.resolveSafePath
    );
    if (resolvedMask) {
      maskBase64 = fs.readFileSync(resolvedMask).toString('base64');
    }
  }

  const transparentBg =
    args.transparent_background === true ||
    effectiveMode === 'remove_bg' ||
    effectiveMode === 'split_layers';

  const layerCount = Math.min(6, Math.max(2, Number(args.layer_count) || 4));
  const hexColor =
    typeof args.hex_color === 'string' && args.hex_color.trim() ? args.hex_color.trim() : '';

  let finalPrompt = rawPrompt || 'Generate asset';
  if (!isVideo) {
    if (effectiveMode === 'remove_bg') {
      finalPrompt =
        `Remove the background cleanly and isolate the primary subject${rawPrompt ? ` (${rawPrompt})` : ''} onto a native transparent RGBA PNG background. Preserve every edge, fine detail, lighting, and exact canvas position of the subject without altering its appearance.`;
    } else if (effectiveMode === 'split_layers') {
      finalPrompt = [
        `Decompose this image into ${layerCount} full-canvas pixel-registered RGBA PNG layers in back-to-front order, keeping every element at its EXACT canvas coordinates, framing, and scale (do not re-center, enlarge, crop, or restyle any element):`,
        `(1) Layer 0: clean opaque background plate with all foreground subjects removed and seamlessly inpainted;`,
        `(2) Layer 1: ONLY the primary foreground subject isolated on native transparent alpha background;`,
        layerCount >= 3
          ? `(3) Layer 2: ONLY secondary middle-ground objects isolated on native transparent alpha background;`
          : '',
        layerCount >= 4
          ? `(4) Layer 3: ONLY text, icons, lighting overlays, or foreground accents isolated on native transparent alpha background;`
          : '',
        rawPrompt ? `Additional decomposition notes: ${rawPrompt}` : '',
      ]
        .filter(Boolean)
        .join('\n');
    } else if (effectiveMode === 'vector_svg') {
      finalPrompt = `${rawPrompt || 'Convert or generate this design'} as a clean, layered, editable SVG graphic (<svg ...>...</svg>) preserving exact composition, sharp vector paths, live text where applicable, and clean layer groups.`;
    } else if (effectiveMode === 'upscale') {
      finalPrompt = `Upscale and enhance micro-detail sharpness of this exact image cleanly. STRICTLY preserve the exact composition, framing, subjects, pose, lighting, and colors${rawPrompt ? `. Notes: ${rawPrompt}` : '.'}`;
    } else if (effectiveMode === 'edit' && (refImageBase64 || args.previous_interaction_id || lastMedia?.interactionId)) {
      const hexNote = hexColor ? ` Target exact HEX color ${hexColor} where applicable.` : '';
      const maskNote = maskBase64
        ? ' MASK RULE: Modify ONLY pixels inside the white region of the attached binary mask image; leave every black-masked pixel completely untouched.'
        : '';
      finalPrompt = `STRICT IN-PLACE EDIT: Preserve the exact same composition, framing, camera angle, lighting, subject identity, pose, style, and every unmentioned object/pixel from the reference image.${maskNote} Apply ONLY this targeted change:${hexNote} ${rawPrompt}`;
    } else if (transparentBg && rawPrompt) {
      finalPrompt = `${rawPrompt}. Render cleanly isolated on a true transparent RGBA PNG background (no fake checkerboard).`;
    }
  }

  const inputBlocks: any[] = [];
  if (refImageBase64) {
    inputBlocks.push({
      type: 'image',
      data: refImageBase64,
      mime_type: refImageMime,
    });
  }
  if (maskBase64) {
    inputBlocks.push({
      type: 'image',
      data: maskBase64,
      mime_type: 'image/png',
    });
  }
  inputBlocks.push({
    type: 'text',
    text: finalPrompt,
  });

  const previousInteractionId =
    !maskBase64 &&
    !args.input_image_base64 &&
    effectiveMode === 'edit' &&
    typeof (args.previous_interaction_id || lastMedia?.interactionId) === 'string' &&
    !args.input_image
      ? String(args.previous_interaction_id || lastMedia?.interactionId).trim()
      : undefined;

  const candidates = args.google_model
    ? [String(args.google_model)]
    : isVideo
      ? ['gemini-omni-1.2-flash', 'gemini-omni-1.1-flash']
      : ['gemini-nano-banana-3', 'gemini-nano-banana-2.1', 'gemini-3.1-flash-image'];
  const reqTimeoutMs = isVideo ? 600000 : 180000;

  let lastStatus = 0;
  let lastErr = '';
  for (const model of candidates) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), reqTimeoutMs);
    const onAbort = () => controller.abort();
    ctx.abortSignal?.addEventListener('abort', onAbort, { once: true });

    try {
      ctx.onStdoutChunk?.(
        `[Gemini API] Calling ${model} for ${isVideo ? 'video' : effectiveMode === 'new' ? 'image generation' : `image ${effectiveMode}`}...\n`
      );

      const requestedSize =
        effectiveMode === 'upscale'
          ? String(args.image_size || '4K').trim()
          : typeof args.image_size === 'string' && args.image_size.trim()
            ? args.image_size.trim()
            : undefined;
      const requestedAspect =
        typeof args.aspect_ratio === 'string' && args.aspect_ratio.trim()
          ? args.aspect_ratio.trim()
          : undefined;

      const sendInteraction = async (opts: {
        usePrevId: boolean;
        useResponseFormat: boolean;
        useTransparentBg: boolean;
      }) => {
        const bodyPayload: Record<string, any> = {
          model,
          input:
            opts.usePrevId && previousInteractionId && inputBlocks.length === 1
              ? finalPrompt
              : inputBlocks,
        };
        if (opts.usePrevId && previousInteractionId) {
          bodyPayload.previous_interaction_id = previousInteractionId;
        }
        if (!isVideo && args.search_grounding === true && effectiveMode === 'new') {
          bodyPayload.tools = [{ type: 'google_search', search_types: ['web_search', 'image_search'] }];
        }

        if (!isVideo && opts.useResponseFormat) {
          const rf: Record<string, any> = {
            type: 'image',
            mime_type: transparentBg ? 'image/png' : 'image/png',
          };
          if (requestedAspect) rf.aspect_ratio = requestedAspect;
          if (requestedSize) rf.image_size = requestedSize;
          if (opts.useTransparentBg && transparentBg) {
            rf.background = 'transparent';
          }
          bodyPayload.response_format = rf;
        } else if (requestedAspect || requestedSize) {
          const ic: Record<string, any> = {};
          if (requestedAspect) ic.aspect_ratio = requestedAspect;
          if (requestedSize) ic.image_size = requestedSize;
          bodyPayload.generation_config = { image_config: ic };
        }

        return await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': apiKey,
            'Api-Revision': '2026-05-20',
          },
          body: JSON.stringify(bodyPayload),
          signal: controller.signal,
        });
      };

      let res = await sendInteraction({
        usePrevId: Boolean(previousInteractionId),
        useResponseFormat: !isVideo && effectiveMode !== 'vector_svg' && (transparentBg || Boolean(requestedAspect) || Boolean(requestedSize)),
        useTransparentBg: transparentBg,
      });

      // Fallback cleanly if optional fields (previous_interaction_id or response_format.background) aren't accepted by a model alias
      if (!res.ok && res.status === 400) {
        const errBodyFirst = await res.text().catch(() => '');
        lastStatus = res.status;
        lastErr = errBodyFirst;
        if (/model|not found/i.test(errBodyFirst)) {
          continue;
        }
        res = await sendInteraction({
          usePrevId: false,
          useResponseFormat: false,
          useTransparentBg: false,
        });
      }

      if (!res.ok) {
        lastStatus = res.status;
        lastErr = await res.text().catch(() => res.statusText);
        if (res.status === 404 || (res.status === 400 && /model|not found/i.test(lastErr))) {
          continue;
        }
        return {
          stdout: '',
          stderr: `Gemini ${model} failed (${res.status}): ${lastErr.slice(0, 800)}`,
          exitCode: 1,
          durationMs: Math.round(performance.now() - startMs),
        };
      }

      const data: any = await res.json();
      const { mcpOutputsDir } = getPathsConfig();
      fs.mkdirSync(mcpOutputsDir, { recursive: true });

      // Vector SVG output path
      if (!isVideo && effectiveMode === 'vector_svg') {
        const svgContent = extractSvgFromResponse(data);
        if (svgContent) {
          const svgName = `gemini-vector-${Date.now()}.svg`;
          const svgPath = path.join(mcpOutputsDir, svgName);
          fs.writeFileSync(svgPath, svgContent, 'utf-8');
          const svgUrl = `/api/mcp-outputs/${svgName}`;
          const summary = JSON.stringify(
            {
              status: 'completed',
              provider: 'google_ai_studio',
              model,
              mediaType: 'svg',
              editMode: effectiveMode,
              mimeType: 'image/svg+xml',
              localPath: svgPath,
              apiUrl: svgUrl,
              interactionId: data?.id,
              svgContent,
            },
            null,
            2
          );
          return {
            stdout: `${summary}\n[MCP Vector SVG saved to: ${svgPath}](${svgUrl})`,
            stderr: '',
            exitCode: 0,
            durationMs: Math.round(performance.now() - startMs),
          };
        }
      }

      const mediaType = isVideo ? 'video' : 'image';
      const collected = collectGeneratedImagesFromResponse(data, mediaType);

      if (collected.length === 0) {
        return {
          stdout: '',
          stderr: `Gemini ${model} returned no ${mediaType} output data: ${JSON.stringify(data).slice(0, 800)}`,
          exitCode: 1,
          durationMs: Math.round(performance.now() - startMs),
        };
      }

      const ts = Date.now();
      const defaultLayerNames = [
        'Background Plate',
        'Primary Subject',
        'Secondary Elements',
        'Text & Overlays',
        'Foreground Accent',
        'Extra Layer',
      ];

      const savedAssets = collected.map((item, idx) => {
        const ext = isVideo
          ? item.mimeType?.includes('webm')
            ? 'webm'
            : 'mp4'
          : item.mimeType?.includes('jpeg') && !transparentBg
            ? 'jpg'
            : item.mimeType?.includes('webp')
              ? 'webp'
              : 'png';
        const prefix = isVideo
          ? 'gemini-video'
          : effectiveMode === 'split_layers'
            ? `gemini-layer-${idx}`
            : 'gemini-image';
        const copyName = `${prefix}-${ts}${collected.length > 1 && effectiveMode !== 'split_layers' ? `-${idx}` : ''}.${ext}`;
        const localPath = path.join(mcpOutputsDir, copyName);
        fs.writeFileSync(localPath, Buffer.from(item.data, 'base64'));
        return {
          id: `layer-${ts}-${idx}`,
          index: idx,
          name:
            effectiveMode === 'split_layers'
              ? defaultLayerNames[idx] || `Layer ${idx}`
              : `Output ${idx + 1}`,
          localPath,
          apiUrl: `/api/mcp-outputs/${copyName}`,
          mimeType: item.mimeType || (isVideo ? 'video/mp4' : 'image/png'),
        };
      });

      const primaryAsset = savedAssets[0];
      const layers =
        !isVideo && (effectiveMode === 'split_layers' || savedAssets.length > 1)
          ? savedAssets
          : undefined;

      if (!isVideo) {
        setLastThreadMedia(ctx.threadId, {
          localPath: primaryAsset.localPath,
          apiUrl: primaryAsset.apiUrl,
          interactionId: typeof data?.id === 'string' ? data.id : undefined,
          ...(layers ? { layers } : {}),
          updatedAt: Date.now(),
        });
      }

      const allSteps = Array.isArray(data?.steps) ? data.steps : [];
      let searchSuggestions: string | undefined;
      for (const st of allSteps) {
        if (st?.type === 'google_search_result' && typeof st.search_suggestions === 'string') {
          searchSuggestions = st.search_suggestions;
        }
      }

      const outputSummary = JSON.stringify(
        {
          status: 'completed',
          provider: 'google_ai_studio',
          model,
          mediaType,
          editMode: isVideo ? 'video' : effectiveMode,
          transparent: transparentBg,
          interactionId: typeof data?.id === 'string' ? data.id : undefined,
          mimeType: primaryAsset.mimeType,
          localPath: primaryAsset.localPath,
          apiUrl: primaryAsset.apiUrl,
          ...(layers ? { layers } : {}),
          ...(searchSuggestions ? { searchGrounded: true } : {}),
        },
        null,
        2
      );
      const linkLines = savedAssets
        .map((a) =>
          isVideo
            ? `[MCP Video saved to: ${a.localPath}](${a.apiUrl})`
            : `[MCP Image saved to: ${a.localPath}](${a.apiUrl})`
        )
        .join('\n');
      const attributionNote = searchSuggestions ? `\nGoogle Image Search Grounding Suggestions: ${searchSuggestions}` : '';

      return {
        stdout: `${outputSummary}\n${linkLines}${attributionNote}`,
        stderr: '',
        exitCode: 0,
        durationMs: Math.round(performance.now() - startMs),
      };
    } catch (err: any) {
      if (ctx.abortSignal?.aborted) {
        return {
          stdout: '',
          stderr: `Gemini ${isVideo ? 'video' : 'image'} generation aborted by user.`,
          exitCode: 130,
          durationMs: Math.round(performance.now() - startMs),
        };
      }
      lastErr = err?.message || String(err);
    } finally {
      clearTimeout(timer);
      ctx.abortSignal?.removeEventListener('abort', onAbort);
    }
  }

  return {
    stdout: '',
    stderr: `Gemini ${isVideo ? 'video' : 'image'} generation failed (${lastStatus || 'error'}): ${lastErr.slice(0, 800)}`,
    exitCode: 1,
    durationMs: Math.round(performance.now() - startMs),
  };
}
