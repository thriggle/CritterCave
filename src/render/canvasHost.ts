import { WORLD_HEIGHT, WORLD_WIDTH } from '../data/constants';
import { Point2D } from '../sim/graph';

export interface CameraState {
  offsetX: number;
  offsetY: number;
  scale: number;
}

export interface CanvasHostCallbacks {
  onWorldClick: (worldPos: Point2D, screenPos: Point2D) => void;
  onWorldHover: (worldPos: Point2D) => void;
  onRightClick?: () => void;
}

export class CanvasHost {
  public readonly canvas: HTMLCanvasElement;
  public readonly ctx: CanvasRenderingContext2D;
  public width = 1;
  public height = 1;
  public dpr = 1;
  public camera: CameraState = { offsetX: 0, offsetY: 0, scale: 1 };
  public hoverWorldPos: Point2D = { x: WORLD_WIDTH / 2, y: WORLD_HEIGHT / 2 };

  private isDragging = false;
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
  };

  public fitWorld(worldW = WORLD_WIDTH, worldH = WORLD_HEIGHT): void {
    // Leave gentle breathing room for top HUD & right inspector drawer
    const usableW = Math.max(300, this.width - 330);
    const usableH = Math.max(220, this.height - 130);
    const scale = Math.min(usableW / worldW, usableH / worldH) * 0.96;
    this.camera.scale = Math.max(0.45, Math.min(1.5, scale));
    this.camera.offsetX = (usableW - worldW * this.camera.scale) * 0.5 + 18;
    this.camera.offsetY = (usableH - worldH * this.camera.scale) * 0.5 + 62;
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

  private bindEvents(): void {
    window.addEventListener('resize', () => {
      this.handleResize();
    });

    this.canvas.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      this.callbacks.onRightClick?.();
    });

    this.canvas.addEventListener('mousedown', (e) => {
      if (e.button !== 0 && e.button !== 1) return;
      this.isDragging = true;
      this.dragMoved = false;
      this.dragStartX = e.clientX;
      this.dragStartY = e.clientY;
      this.camStartX = this.camera.offsetX;
      this.camStartY = this.camera.offsetY;
    });

    window.addEventListener('mousemove', (e) => {
      const rect = this.canvas.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      this.hoverWorldPos = this.screenToWorld(sx, sy);
      this.callbacks.onWorldHover(this.hoverWorldPos);

      if (!this.isDragging) return;
      const dx = e.clientX - this.dragStartX;
      const dy = e.clientY - this.dragStartY;
      if (Math.hypot(dx, dy) > 5) {
        this.dragMoved = true;
      }
      if (this.dragMoved) {
        this.camera.offsetX = this.camStartX + dx;
        this.camera.offsetY = this.camStartY + dy;
      }
    });

    window.addEventListener('mouseup', (e) => {
      if (!this.isDragging) return;
      const wasDrag = this.dragMoved;
      this.isDragging = false;
      this.dragMoved = false;

      if (!wasDrag && e.button === 0) {
        const rect = this.canvas.getBoundingClientRect();
        const sx = e.clientX - rect.left;
        const sy = e.clientY - rect.top;
        const worldPos = this.screenToWorld(sx, sy);
        this.callbacks.onWorldClick(worldPos, { x: sx, y: sy });
      }
    });

    this.canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const rect = this.canvas.getBoundingClientRect();
        const sx = e.clientX - rect.left;
        const sy = e.clientY - rect.top;
        const before = this.screenToWorld(sx, sy);

        const zoomFactor = e.deltaY < 0 ? 1.1 : 0.91;
        this.camera.scale = Math.max(0.45, Math.min(2.25, this.camera.scale * zoomFactor));

        this.camera.offsetX = sx - before.x * this.camera.scale;
        this.camera.offsetY = sy - before.y * this.camera.scale;
      },
      { passive: false }
    );
  }
}
