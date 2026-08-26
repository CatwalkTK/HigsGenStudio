const freeze = (value) => Object.freeze(value);

class ModelAdapter {
  constructor(id, engine) {
    this.id = id;
    this.engine = freeze({ ...engine });
  }

  describe() {
    return {
      id: this.id,
      provider: 'higgsfield-mcp',
      model: this.engine.model,
      label: this.engine.label,
      capabilities: {
        minDuration: 4,
        maxDuration: this.engine.duration,
        fixedDuration: null,
        nativeAudio: this.engine.nativeAudio,
        references: true,
        singleGeneration: true,
      },
      pricing: { estimatedCredits: this.engine.estCost },
      virtual: Boolean(this.engine.virtual),
    };
  }

  estimate(input = {}) {
    return {
      adapterId: this.id,
      model: this.engine.model,
      duration: Number(input.duration ?? this.engine.duration),
      estimatedCredits: this.engine.estCost,
      requiresLiveQuote: !this.engine.virtual,
      dialogue: Boolean(input.dialogue),
    };
  }

  buildHandoff(input = {}) {
    if (this.engine.virtual) throw new Error('Virtual adapters must be resolved before handoff');
    return {
      provider: 'higgsfield-mcp',
      operation: 'generate_video',
      request: {
        model: this.engine.model,
        duration: Number(input.duration ?? this.engine.duration),
        prompt: String(input.prompt ?? ''),
        aspect_ratio: String(input.aspectRatio ?? 'auto'),
        ...(input.resolution ? { resolution: String(input.resolution) } : {}),
        ...(input.mode ? { mode: String(input.mode) } : {}),
        ...(input.genre && this.engine.model === 'seedance_2_0' ? { genre: String(input.genre) } : {}),
        ...(input.bitrateMode ? { bitrate_mode: String(input.bitrateMode) } : {}),
        generate_audio: this.engine.nativeAudio ? input.generateAudio !== false : false,
        medias: Array.isArray(input.medias) ? input.medias : [],
      },
      guard: { operation: 'estimate_video_cost', use_unlim: false },
    };
  }
}

export class ModelAdapterRegistry {
  constructor(engines) {
    this.adapters = new Map(Object.entries(engines).map(([id, engine]) => [id, new ModelAdapter(id, engine)]));
  }

  resolve(id, input = {}) {
    const requested = this.adapters.get(id);
    if (!requested) {
      const error = new Error(`Unknown model adapter: ${id}`);
      error.statusCode = 404;
      throw error;
    }
    if (!requested.engine.virtual) return requested;
    return this.adapters.get(input.dialogue ? 'seedance-2' : 'minimax-h3');
  }

  list() {
    return [...this.adapters.values()].map((adapter) => adapter.describe());
  }

  estimate(id, input = {}) {
    const adapter = this.resolve(id, input);
    return { requestedAdapterId: id, resolvedAdapterId: adapter.id, ...adapter.estimate(input) };
  }

  buildHandoff(id, input = {}) {
    const adapter = this.resolve(id, input);
    return { requestedAdapterId: id, resolvedAdapterId: adapter.id, ...adapter.buildHandoff(input) };
  }
}
