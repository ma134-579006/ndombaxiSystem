import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { AppRelease } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { webAppRelease } from './web-apps';

/** Página oficial de downloads (site) — destino do botão "Atualizar Agora". */
export const OFFICIAL_DOWNLOAD_PAGE = 'https://lpsvendas.com.de/baixar';

/** `android-loja` = app LPS Loja (clientes da loja online). `*-kwanza` = app LPS Kwanza (associados). */
export type Platform = 'windows' | 'windows7' | 'windows7-32' | 'android' | 'android-loja' | 'android-kwanza' | 'windows-kwanza' | 'ios';
export const PLATFORMS: Platform[] = ['windows', 'windows7', 'windows7-32', 'android', 'android-loja', 'android-kwanza', 'windows-kwanza', 'ios'];

/** Forma pública de uma versão — o que o site e as apps podem ver. */
export interface PublicRelease {
  platform: Platform;
  version: string;
  minSupported: string | null;
  downloadPageUrl: string | null;
  /** Link direto — só para ficheiros das releases do GitHub do próprio sistema. */
  downloadUrl: string | null;
  fileSize: number | null;
  sha256: string | null;
  notes: string[];
  fixes: string[];
  requirements: string | null;
  mandatory: boolean;
  releasedAt: string;
}

@Injectable()
export class DownloadsService {
  constructor(private readonly prisma: PrismaService) {}

  private static assertPlatform(p: string): Platform {
    if (!PLATFORMS.includes(p as Platform)) {
      throw new BadRequestException(`Plataforma inválida: ${p}. Use windows, windows7, windows7-32, android, android-loja, android-kwanza, windows-kwanza ou ios.`);
    }
    return p as Platform;
  }

  /**
   * Converte para a forma pública. Repare no que fica DE FORA: `fileUrl`, o link
   * direto do armazenamento. O cliente final nunca o vê — é sempre encaminhado
   * para a `downloadPageUrl`, a página oficial. Assim o link do Drive/Mega pode
   * mudar sem partir nada, e ninguém partilha um ficheiro sem passar pela página
   * onde estão o hash e a versão.
   */
  private static toPublic(r: AppRelease): PublicRelease {
    return {
      platform: r.platform as Platform,
      version: r.version,
      minSupported: r.minSupported,
      // Sempre há saída: sem página própria, manda para a página oficial do site.
      downloadPageUrl: r.downloadPageUrl?.trim() || OFFICIAL_DOWNLOAD_PAGE,
      // O instalador publicado pelo CI (GitHub Releases, repositório público) pode
      // ser descarregado diretamente pela página oficial; outros links ficam ocultos.
      downloadUrl: /^https:\/\/github\.com\/[^/]+\/[^/]+\/releases\/download\//.test(r.fileUrl) ? r.fileUrl : null,
      fileSize: r.fileSize,
      sha256: r.sha256,
      notes: Array.isArray(r.notes) ? (r.notes as string[]) : [],
      fixes: Array.isArray(r.fixes) ? (r.fixes as string[]) : [],
      requirements: r.requirements,
      // POLÍTICA: toda a versão nova é obrigatória — a app antiga fica bloqueada
      // (com o botão para o site oficial) até ser atualizada. Também é o que faz
      // trancar as apps já instaladas, que ainda leem este campo.
      mandatory: true,
      releasedAt: r.releasedAt.toISOString(),
    };
  }

  /** A versão publicada mais recente de uma plataforma (a que a app consulta). */
  async latest(platformRaw: string): Promise<PublicRelease | null> {
    const platform = DownloadsService.assertPlatform(platformRaw);
    const rel = await this.prisma.appRelease.findFirst({
      where: { platform, published: true },
      orderBy: { releasedAt: 'desc' },
    });
    return rel ? DownloadsService.toPublic(rel) : null;
  }

  /**
   * O que a APP recebe. As apps Android até 12/2026 foram assinadas com uma chave diferente em cada
   * compilação: o telemóvel recusa instalar por cima e o ecrã ficava em «A instalar… 100 %» para sempre.
   * Essas apps não enviam `chave=1`; sem SHA-256 mostram o botão «Atualizar Agora», que abre a página
   * oficial com a explicação (desinstalar e instalar de novo, só desta vez).
   */
  async latestForApp(platform: string, chaveFixa: boolean, userAgent?: string): Promise<PublicRelease | null> {
    const web = webAppRelease(DownloadsService.assertPlatform(platform), userAgent);
    if (web) return web;
    const rel = await this.latest(platform);
    if (!rel || chaveFixa || !platform.startsWith('android')) return rel;
    return { ...rel, sha256: null, downloadPageUrl: `${OFFICIAL_DOWNLOAD_PAGE}?reinstalar=1` };
  }

  /** A mais recente de cada plataforma — alimenta a página oficial de downloads. */
  async publicLatestAll(): Promise<Record<Platform, PublicRelease | null>> {
    const out = { windows: null, windows7: null, 'windows7-32': null, android: null, 'android-loja': null, 'android-kwanza': null, 'windows-kwanza': null, ios: null } as Record<Platform, PublicRelease | null>;
    await Promise.all(PLATFORMS.map(async (p) => { out[p] = await this.latest(p); }));
    return out;
  }

  // ── Super Admin ────────────────────────────────────────────

  /** Todas as versões (publicadas ou não), para o painel de gestão. */
  listAll(): Promise<AppRelease[]> {
    return this.prisma.appRelease.findMany({
      orderBy: [{ platform: 'asc' }, { releasedAt: 'desc' }],
    });
  }

  async create(dto: UpsertReleaseInput): Promise<AppRelease> {
    const platform = DownloadsService.assertPlatform(dto.platform);
    if (!dto.version?.trim()) throw new BadRequestException('A versão é obrigatória.');
    if (!dto.fileUrl?.trim()) throw new BadRequestException('O link do ficheiro é obrigatório.');
    return this.prisma.appRelease.create({
      data: {
        platform,
        version: dto.version.trim(),
        minSupported: dto.minSupported?.trim() || null,
        fileUrl: dto.fileUrl.trim(),
        downloadPageUrl: dto.downloadPageUrl?.trim() || null,
        fileSize: dto.fileSize ?? null,
        sha256: dto.sha256?.trim() || null,
        notes: dto.notes ?? [],
        fixes: dto.fixes ?? [],
        requirements: dto.requirements?.trim() || null,
        mandatory: dto.mandatory ?? false,
        published: dto.published ?? false,
      },
    });
  }

  async update(id: string, dto: Partial<UpsertReleaseInput>): Promise<AppRelease> {
    await this.getOrThrow(id);
    return this.prisma.appRelease.update({
      where: { id },
      data: {
        ...(dto.platform !== undefined ? { platform: DownloadsService.assertPlatform(dto.platform) } : {}),
        ...(dto.version !== undefined ? { version: dto.version.trim() } : {}),
        ...(dto.minSupported !== undefined ? { minSupported: dto.minSupported?.trim() || null } : {}),
        ...(dto.fileUrl !== undefined ? { fileUrl: dto.fileUrl.trim() } : {}),
        ...(dto.downloadPageUrl !== undefined ? { downloadPageUrl: dto.downloadPageUrl?.trim() || null } : {}),
        ...(dto.fileSize !== undefined ? { fileSize: dto.fileSize } : {}),
        ...(dto.sha256 !== undefined ? { sha256: dto.sha256?.trim() || null } : {}),
        ...(dto.notes !== undefined ? { notes: dto.notes } : {}),
        ...(dto.fixes !== undefined ? { fixes: dto.fixes } : {}),
        ...(dto.requirements !== undefined ? { requirements: dto.requirements?.trim() || null } : {}),
        ...(dto.mandatory !== undefined ? { mandatory: dto.mandatory } : {}),
        ...(dto.published !== undefined ? { published: dto.published } : {}),
        ...(dto.releasedAt !== undefined ? { releasedAt: new Date(dto.releasedAt) } : {}),
      },
    });
  }

  async remove(id: string): Promise<{ deleted: boolean }> {
    await this.getOrThrow(id);
    await this.prisma.appRelease.delete({ where: { id } });
    return { deleted: true };
  }

  /**
   * Publica uma versão e despublica as outras da MESMA plataforma — só pode
   * haver uma "mais recente" por plataforma. Faz-se numa transação para nunca
   * existir um instante com zero (ou duas) versões ativas.
   */
  async publish(id: string): Promise<AppRelease> {
    const rel = await this.getOrThrow(id);
    const [, updated] = await this.prisma.$transaction([
      this.prisma.appRelease.updateMany({
        where: { platform: rel.platform, published: true, NOT: { id } },
        data: { published: false },
      }),
      this.prisma.appRelease.update({ where: { id }, data: { published: true } }),
    ]);
    return updated;
  }

  private async getOrThrow(id: string): Promise<AppRelease> {
    const rel = await this.prisma.appRelease.findUnique({ where: { id } });
    if (!rel) throw new NotFoundException('Versão não encontrada.');
    return rel;
  }
}

export interface UpsertReleaseInput {
  platform: string;
  version: string;
  minSupported?: string | null;
  fileUrl: string;
  downloadPageUrl?: string | null;
  fileSize?: number | null;
  sha256?: string | null;
  notes?: string[];
  fixes?: string[];
  requirements?: string | null;
  mandatory?: boolean;
  published?: boolean;
  releasedAt?: string;
}
