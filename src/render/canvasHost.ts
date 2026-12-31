import { WORLD_HEIGHT, WORLD_WIDTH } from '../data/constants';
import { Point2D } from '../sim/graph';

export const MIN_CAMERA_SCALE = 0.45;
export const MAX_CAMERA_SCALE = 2.5;
export const DRAG_DEADZONE_PX = 8;
export const MOBILE_BREAKPOINT_PX = 900;

export interface CameraState {
  offsetX: number;
  offsetY: number;
  scale: number;
}

export interface CanvasHostCallbacks {
  onWorldClick: (worldPos: Point2D, screenPos: Point2D, pointerType?: string) => void;
  onWorldHover: (worldPos: Point2D) => void;
  onRightClick?: () => void;
}

export function clampCameraScale(scale: number): number {
  return Math.max(MIN_CAMERA_SCALE, Math.min(MAX_CAMERA_SCALE, scale));
}

export function clampCameraPan(
  camera: CameraState,
  viewportW: number,
  viewportH: number,
  worldW: number,
  worldH: number
): CameraState {
  const marginX = Math.min(120, viewportW * 0.3);
  const marginY = Math.min(120, viewportH * 0.3);
  const scaledW = worldW * camera.scale;
  const scaledH = worldH * camera.scale;
  const minOffsetX = marginX - scaledW;
  const maxOffsetX = viewportW - marginX;
  const minOffsetY = marginY - scaledH;
  const maxOffsetY = viewportH - marginY;
  return {
    scale: camera.scale,
    offsetX: Math.max(minOffsetX, Math.min(maxOffsetX, camera.offsetX)),
    offsetY: Math.max(minOffsetY, Math.min(maxOffsetY, camera.offsetY))
  };
}

export function computePinchCameraUpdate(
  camera: CameraState,
  prevA: Point2D,
  prevB: Point2D,
  nextA: Point2D,
  nextB: Point2D
): CameraState {
  const prevMidX = (prevA.x + prevB.x) * 0.5;
  const prevMidY = (prevA.y + prevB.y) * 0.5;
  const nextMidX = (nextA.x + nextB.x) * 0.5;
  const nextMidY = (nextA.y + nextB.y) * 0.5;

  const prevDist = Math.hypot(prevB.x - prevA.x, prevB.y - prevA.y);
  const nextDist = Math.hypot(nextB.x - nextA.x, nextB.y - nextA.y);

  const worldMidX = (prevMidX - camera.offsetX) / camera.scale;
  const worldMidY = (prevMidY - camera.offsetY) / camera.scale;

  const nextScale =
    prevDist > 1 && nextDist > 1
      ? clampCameraScale(camera.scale * (nextDist / prevDist))
      : camera.scale;

  return {
    scale: nextScale,
    offsetX: nextMidX - worldMidX * nextScale,
    offsetY: nextMidY - worldMidY * nextScale
  };
}

export function computeFitCamera(
  viewportW: number,
  viewportH: number,
  worldW: number,
  worldH: number
): CameraState {
  if (viewportW < MOBILE_BREAKPOINT_PX) {
    const usableW = Math.max(280, viewportW);
    const usableH = Math.max(180, viewportH - 140);
    const scale = Math.max(MIN_CAMERA_SCALE, Math.min(1.8, Math.min(usableW / worldW, usableH / worldH) * 0.96));
    return {
      scale,
      offsetX: (usableW - worldW * scale) * 0.5,
      offsetY: (usableH - worldH * scale) * 0.5 + 84
    };
  }

  // Desktop (>= 900px): leave gentle breathing room for top HUD & right inspector drawer
  const usableW = Math.max(300, viewportW - 330);
  const usableH = Math.max(220, viewportH - 130);
  const scale = Math.max(MIN_CAMERA_SCALE, Math.min(1.5, Math.min(usableW / worldW, usableH / worldH) * 0.96));
  return {
    scale,
    offsetX: (usableW - worldW * scale) * 0.5 + 18,
    offsetY: (usableH - worldH * scale) * 0.5 + 62
  };
}

export function computeFocusCamera(
  viewportW: number,
  viewportH: number,
  worldW: number,
  worldH: number,
  wx: number,
  wy: number,
  minScale: number,
  currentScale: number
): CameraState {
  const scale = clampCameraScale(Math.max(minScale, currentScale));
  const centerX =
    viewportW >= MOBILE_BREAKPOINT_PX ? (viewportW - 330) * 0.5 + 18 : viewportW * 0.5;
  const centerY =
    viewportW >= MOBILE_BREAKPOINT_PX
      ? (viewportH - 130) * 0.5 + 62
      : 98 + Math.max(120, viewportH - 160) * 0.5;
  return clampCameraPan(
    {
      scale,
      offsetX: centerX - wx * scale,
      offsetY: centerY - wy * scale
    },
    viewportW,
    viewportH,
    worldW,
    worldH
  );
}

export class CanvasHost {
  public readonly canvas: HTMLCanvasElement;
  public readonly ctx: CanvasRenderingContext2D;
  public width = 1;
  public height = 1;
  public dpr = 1;
  public camera: CameraState = { offsetX: 0, offsetY: 0, scale: 1 };
  public hoverWorldPos: Point2D = { x: WORLD_WIDTH / 2, y: WORLD_HEIGHT / 2 };

  private worldW = WORLD_WIDTH;
  private worldH = WORLD_HEIGHT;
  private activePointers = new Map<number, Point2D>();
  private primaryPointerId: number | null = null;
  private downPointerType = 'mouse';
  private downButton = 0;
  private pinchActive = false;
  private dragMoved = false;
  private dragStartX = 0;
  private dragStartY = 0;
  private camStartX = 0;
  private camStartY = 0;
  private callbacks: CanvasHostCallbacks;

  constructor(canvas: HTMLCanvasElement, callbacks: CanvasHostCallbacks) {
    this.canvas = canvas;
    const context = canvas.getContext('2d');
    if (!context) {
      throw new Error('Could not initialize 2D canvas context');
    }
    this.ctx = context;
    this.callbacks = callbacks;

    this.handleResize();
    this.fitWorld(WORLD_WIDTH, WORLD_HEIGHT);
    this.bindEvents();
  }

  public handleResize = (): void => {
    const rect = this.canvas.parentElement?.getBoundingClientRect();
    this.width = Math.max(320, rect?.width ?? window.innerWidth);
    this.height = Math.max(240, rect?.height ?? window.innerHeight);
    this.dpr = Math.min(2, window.devicePixelRatio || 1);

    this.canvas.width = Math.floor(this.width * this.dpr);
    this.canvas.height = Math.floor(this.height * this.dpr);
    this.canvas.style.width = `${this.width}px`;
    this.canvas.style.height = `${this.height}px`;

    this.camera = clampCameraPan(this.camera, this.width, this.height, this.worldW, this.worldH);
  };

  public fitWorld(worldW = WORLD_WIDTH, worldH = WORLD_HEIGHT): void {
    this.worldW = worldW;
    this.worldH = worldH;
    this.camera = clampCameraPan(
      computeFitCamera(this.width, this.height, worldW, worldH),
      this.width,
      this.height,
      worldW,
      worldH
    );
  }

  public focusWorldPoint(wx: number, wy: number, minScale = 0.78): void {
    this.camera = computeFocusCamera(
      this.width,
      this.height,
      this.worldW,
      this.worldH,
      wx,
      wy,
      minScale,
      this.camera.scale
    );
  }

  public screenToWorld(sx: number, sy: number): Point2D {
    return {
      x: (sx - this.camera.offsetX) / this.camera.scale,
      y: (sy - this.camera.offsetY) / this.camera.scale
    };
  }

  public worldToScreen(wx: number, wy: number): Point2D {
    return {
      x: wx * this.camera.scale + this.camera.offsetX,
      y: wy * this.camera.scale + this.camera.offsetY
    };
  }

  public beginWorldTransform(): void {
    this.ctx.save();
    this.ctx.scale(this.dpr, this.dpr);
    this.ctx.clearRect(0, 0, this.width, this.height);
    this.ctx.translate(this.camera.offsetX, this.camera.offsetY);
    this.ctx.scale(this.camera.scale, this.camera.scale);
  }

  public endWorldTransform(): void {
    this.ctx.restore();
  }

  private toLocalPoint(e: PointerEvent | WheelEvent): Point2D {
    const rect = this.canvas.getBoundingClientRect();
    return {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top
    };
  }

  private bindEvents(): void {
    window.addEventListener('resize', () => {
      this.handleResize();
    });

    this.canvas.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      this.callbacks.onRightClick?.();
    });

    this.canvas.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0 && e.button !== 1) return;

      const pt = this.toLocalPoint(e);
      try {
        this.canvas.setPointerCapture?.(e.pointerId);
      } catch {
        // Ignore if pointer capture is unavailable for synthetic events
      }

      this.activePointers.set(e.pointerId, pt);

      if (this.activePointers.size === 1) {
        this.primaryPointerId = e.pointerId;
        this.downPointerType = e.pointerType || 'mouse';
        this.downButton = e.button;
        this.pinchActive = false;
        this.dragMoved = false;
        this.dragStartX = pt.x;
        this.dragStartY = pt.y;
        this.camStartX = this.camera.offsetX;
        this.camStartY = this.camera.offsetY;
      } else {
        this.pinchActive = true;
        this.dragMoved = true;
      }
    });

    this.canvas.addEventListener('pointermove', (e) => {
      const pt = this.toLocalPoint(e);
      this.hoverWorldPos = this.screenToWorld(pt.x, pt.y);
      this.callbacks.onWorldHover(this.hoverWorldPos);

      if (!this.activePointers.has(e.pointerId)) return;

      if (this.activePointers.size >= 2) {
        const entries = Array.from(this.activePointers.entries());
        const [idA, prevA] = entries[0];
        const [idB, prevB] = entries[1];
        this.activePointers.set(e.pointerId, pt);
        const nextA = this.activePointers.get(idA)!;
        const nextB = this.activePointers.get(idB)!;

        this.camera = clampCameraPan(
          computePinchCameraUpdate(this.camera, prevA, prevB, nextA, nextB),
          this.width,
          this.height,
          this.worldW,
          this.worldH
        );
        this.pinchActive = true;
        this.dragMoved = true;
        return;
      }

      this.activePointers.set(e.pointerId, pt);
      if (e.pointerId !== this.primaryPointerId) return;

      const dx = pt.x - this.dragStartX;
      const dy = pt.y - this.dragStartY;
      if (!this.dragMoved && Math.hypot(dx, dy) > DRAG_DEADZONE_PX) {
        this.dragMoved = true;
      }
      if (this.dragMoved) {
        this.camera = clampCameraPan(
          {
            scale: this.camera.scale,
            offsetX: this.camStartX + dx,
            offsetY: this.camStartY + dy
          },
          this.width,
          this.height,
          this.worldW,
          this.worldH
        );
      }
    });

    const handlePointerEnd = (e: PointerEvent): void => {
      if (this.canvas.hasPointerCapture?.(e.pointerId)) {
        try {
          this.canvas.releasePointerCapture(e.pointerId);
        } catch {
          // Ignore release errors
        }
      }
      if (!this.activePointers.has(e.pointerId)) return;

      const pt = this.toLocalPoint(e);
      const isTap =
        e.type === 'pointerup' &&
        this.activePointers.size === 1 &&
        !this.pinchActive &&
        !this.dragMoved &&
        e.pointerId === this.primaryPointerId &&
        (this.downPointerType !== 'mouse' || this.downButton === 0);

      this.activePointers.delete(e.pointerId);

      if (this.activePointers.size === 1) {
        const [remainingId, remainingPt] = Array.from(this.activePointers.entries())[0];
        this.primaryPointerId = remainingId;
        this.dragStartX = remainingPt.x;
        this.dragStartY = remainingPt.y;
        this.camStartX = this.camera.offsetX;
        this.camStartY = this.camera.offsetY;
        this.pinchActive = true;
      } else if (this.activePointers.size === 0) {
        this.primaryPointerId = null;
        this.pinchActive = false;
        this.dragMoved = false;
      }

      if (isTap) {
        const worldPos = this.screenToWorld(pt.x, pt.y);
        this.callbacks.onWorldClick(worldPos, pt, this.downPointerType);
      }
    };

    this.canvas.addEventListener('pointerup', handlePointerEnd);
    this.canvas.addEventListener('pointercancel', handlePointerEnd);

    this.canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const pt = this.toLocalPoint(e);
        const before = this.screenToWorld(pt.x, pt.y);

        const zoomFactor = e.deltaY < 0 ? 1.1 : 0.91;
        const nextScale = clampCameraScale(this.camera.scale * zoomFactor);
        this.camera = clampCameraPan(
          {
            scale: nextScale,
            offsetX: pt.x - before.x * nextScale,
            offsetY: pt.y - before.y * nextScale
          },
          this.width,
          this.height,
          this.worldW,
          this.worldH
        );
      },
      { passive: false }
    );
  }
}
