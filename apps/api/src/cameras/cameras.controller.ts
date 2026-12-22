import { pipeline } from 'node:stream';
import { safeGet } from '../common/net/safe-request';
import { Body, Controller, Get, Header, Param, Patch, Post, Query, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { Transform, Type } from 'class-transformer';
import type { JwtPayload } from '@nexus/types';
import { IsBoolean, IsIn, IsNumber, IsOptional, IsString, Length, Max, Min } from 'class-validator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Roles } from '../auth/decorators/roles.decorator';
import { Role } from '../rbac/roles.enum';
import { TenantContext } from '../tenancy/tenant-context';
import { CamerasService } from './cameras.service';
import { CameraRecorderService } from './recorder.service';
import { PublicWebcamsService } from './public-webcams.service';

class CameraDto {
  @IsString() @Length(1, 120)
  name!: string;

  @IsOptional() @IsString() @Length(0, 500)
  streamUrl?: string;

  @IsOptional() @IsString() @Length(0, 500)
  snapshotUrl?: string;

  @IsOptional() @IsIn(['AUTO', 'HLS', 'MJPEG', 'MP4'])
  kind?: string;

  @IsOptional() @IsIn(['STREAM', 'P2P'])
  connType?: string;

  @IsOptional() @IsString() @Length(0, 120)
  deviceSn?: string;

  @IsOptional() @IsString() @Length(0, 500)
  appIos?: string;

  @IsOptional() @IsString() @Length(0, 500)
  appAndroid?: string;

  @IsOptional() @IsString() @Length(0, 300)
  notes?: string;

  @IsOptional() @IsBoolean()
  record?: boolean;

  @IsOptional() @IsNumber() @Min(-90) @Max(90)
  geoLat?: number | null;

  @IsOptional() @IsNumber() @Min(-180) @Max(180)
  geoLng?: number | null;
}

class CameraUpdateDto {
  @IsOptional() @IsString() @Length(1, 120)
  name?: string;

  @IsOptional() @IsString() @Length(0, 500)
  streamUrl?: string;

  @IsOptional() @IsString() @Length(0, 500)
  snapshotUrl?: string;

  @IsOptional() @IsIn(['AUTO', 'HLS', 'MJPEG', 'MP4'])
  kind?: string;

  @IsOptional() @IsIn(['STREAM', 'P2P'])
  connType?: string;

  @IsOptional() @IsString() @Length(0, 120)
  deviceSn?: string;

  @IsOptional() @IsString() @Length(0, 500)
  appIos?: string;

  @IsOptional() @IsString() @Length(0, 500)
  appAndroid?: string;

  @IsOptional() @IsString() @Length(0, 300)
  notes?: string;

  @IsOptional() @IsBoolean()
  record?: boolean;

  @IsOptional() @IsBoolean()
  isActive?: boolean;

  /** Posição no mapa; envie ambos (ou null para limpar). */
  @IsOptional() @IsNumber() @Min(-90) @Max(90)
  geoLat?: number | null;

  @IsOptional() @IsNumber() @Min(-180) @Max(180)
  geoLng?: number | null;
}

class NearbyQuery {
  @Type(() => Number) @IsNumber() @Min(-90) @Max(90)
  lat!: number;

  @Type(() => Number) @IsNumber() @Min(-180) @Max(180)
  lng!: number;

  @IsOptional() @Type(() => Number) @IsNumber() @Min(1) @Max(250)
  radiusKm?: number;

  @IsOptional() @Transform(({ obj }) => obj.auto === true || obj.auto === '1' || obj.auto === 'true') @IsBoolean()
  auto?: boolean;
}

/** Câmaras: configurar (manual/QR), ver ao vivo e gravações (30 dias). */
@ApiTags('cameras')
@ApiBearerAuth()
@Controller('cameras')
export class CamerasController {
  constructor(
    private readonly cameras: CamerasService,
    private readonly recorder: CameraRecorderService,
    private readonly ctx: TenantContext,
    private readonly webcams: PublicWebcamsService,
  ) {}

  @Get('public/nearby')
  @Roles(Role.CASHIER)
  @ApiOperation({ summary: 'Câmaras públicas (Windy Webcams) perto de um ponto do mapa' })
  publicNearby(@Query() q: NearbyQuery) {
    this.ctx.requireTenantSchema();
    // auto=1 → alarga o raio sozinho até encontrar as câmaras mais próximas.
    return q.auto ? this.webcams.nearest(q.lat, q.lng, q.radiusKm ?? 10) : this.webcams.nearby(q.lat, q.lng, q.radiusKm ?? 25);
  }

  @Get()
  @Roles(Role.STORE_MANAGER)
  @ApiOperation({ summary: 'Lista as câmaras configuradas' })
  list() {
    return this.cameras.list(this.ctx.requireTenantSchema());
  }

  @Post()
  @Roles(Role.COMPANY_ADMIN)
  @ApiOperation({ summary: 'Configura uma câmara (manual ou dados lidos do QR)' })
  create(@Body() dto: CameraDto, @CurrentUser() user: JwtPayload) {
    return this.cameras.create(this.ctx.requireTenantSchema(), user.sub, dto);
  }

  @Patch(':id')
  @Roles(Role.COMPANY_ADMIN)
  @ApiOperation({ summary: 'Atualiza/desativa uma câmara (nunca elimina)' })
  update(@Param('id') id: string, @Body() dto: CameraUpdateDto, @CurrentUser() user: JwtPayload) {
    return this.cameras.update(this.ctx.requireTenantSchema(), user.sub, id, dto);
  }

  @Post(':id/test')
  @Roles(Role.COMPANY_ADMIN)
  @ApiOperation({ summary: 'Testa a ligação REAL à câmara' })
  test(@Param('id') id: string) {
    return this.cameras.test(this.ctx.requireTenantSchema(), id);
  }

  // ── gravações (instantâneos, retenção 30 dias) ─────────────
  @Get(':id/recordings')
  @Roles(Role.STORE_MANAGER)
  @ApiOperation({ summary: 'Dias com gravações desta câmara' })
  days(@Param('id') id: string) {
    return { days: this.recorder.listDays(this.ctx.requireTenantSchema(), id) };
  }

  @Get(':id/recordings/:day')
  @Roles(Role.STORE_MANAGER)
  @ApiOperation({ summary: 'Fotogramas gravados num dia' })
  frames(@Param('id') id: string, @Param('day') day: string) {
    return { frames: this.recorder.listFrames(this.ctx.requireTenantSchema(), id, day) };
  }

  @Get(':id/recordings/:day/:file')
  @Roles(Role.STORE_MANAGER)
  @Header('Cache-Control', 'private, max-age=3600')
  @ApiOperation({ summary: 'Um fotograma gravado (JPEG)' })
  frame(@Param('id') id: string, @Param('day') day: string, @Param('file') file: string, @Res() res: Response) {
    const buf = this.recorder.frame(this.ctx.requireTenantSchema(), id, day, file);
    if (!buf) { res.status(404).json({ message: 'Fotograma não encontrado.' }); return; }
    res.setHeader('Content-Type', 'image/jpeg');
    res.send(buf);
  }

  /** PROXY do stream para o browser (resolve CORS/mixed-content do MJPEG). */
  @Get(':id/live')
  @Roles(Role.STORE_MANAGER)
  @ApiOperation({ summary: 'Stream ao vivo via proxy (MJPEG/MP4)' })
  async live(@Param('id') id: string, @Res() res: Response, @Query('snapshot') snapshot?: string) {
    const schema = this.ctx.requireTenantSchema();
    const cams = await this.cameras.list(schema);
    const cam = cams.find((c) => c.id === id);
    if (!cam) { res.status(404).json({ message: 'Câmara não encontrada.' }); return; }
    const url = snapshot === '1' && cam.snapshot_url ? cam.snapshot_url : cam.stream_url;
    if (!url) { res.status(400).json({ message: 'Câmara de nuvem (P2P) não tem stream HTTP — vê-se na app pelo Guia (3 QR).' }); return; }
    try {
      const upstream = await safeGet(url, { timeoutMs: 15_000 });
      if (!upstream.ok) { upstream.body.destroy(); res.status(502).json({ message: `Câmara respondeu ${upstream.status}.` }); return; }
      // Só vídeo e imagem passam: uma página ou um JSON devolvidos daqui seriam do domínio da API.
      if (upstream.type && !/^(video\/|image\/(?!svg)|multipart\/x-mixed-replace|audio\/|application\/(vnd\.apple\.mpegurl|x-mpegurl|mpegurl|octet-stream|dash\+xml|mp4))/.test(upstream.type)) {
        upstream.body.destroy(); res.status(502).json({ message: 'O endereço não devolveu vídeo nem imagem.' }); return;
      }
      res.setHeader('Content-Type', upstream.type || 'application/octet-stream');
      res.on('close', () => upstream.body.destroy());
      await new Promise<void>((done) => pipeline(upstream.body, res, () => done()));
    } catch {
      if (!res.headersSent) res.status(502).json({ message: 'Não foi possível ligar à câmara.' });
      else res.end();
    }
  }
}
