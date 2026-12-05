/**
 * LPS Kwanza — ferramentas de afiliação do associado (como no Kikolo Online):
 * afiliar a vários produtos de uma vez e remover a afiliação a um produto.
 */
import { Body, Controller, Delete, Headers, HttpCode, HttpStatus, NotFoundException, Param, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsBoolean, IsNumber, IsString, Max, MaxLength, Min, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
import { Prisma } from '@prisma/client';
import { Public } from '../auth/decorators/public.decorator';
import { PrismaService } from '../prisma/prisma.service';
import { KwanzaService } from './kwanza.service';

const T = (name: string) => Prisma.raw(`nexus_public."${name}"`);

class BulkItem { @IsString() @MaxLength(80) companyCode!: string; @IsString() @MaxLength(80) productCode!: string; }
class BulkDto { @IsArray() @ArrayMaxSize(500) @ValidateNested({ each: true }) @Type(() => BulkItem) items!: BulkItem[]; }
class PublishManyDto extends BulkDto { @IsBoolean() published!: boolean; }
class MarkupManyDto extends BulkDto { @IsNumber() @Min(0) @Max(100) markupPct!: number; }

@ApiTags('kwanza')
@Public()
@Controller('kwanza/me/affiliations')
export class KwanzaAffiliateController {
  constructor(private readonly k: KwanzaService, private readonly prisma: PrismaService) {}

  @Post('bulk') @HttpCode(HttpStatus.OK) @ApiOperation({ summary: 'Afilia a vários produtos de uma vez' })
  async bulk(@Body() d: BulkDto, @Headers('authorization') a?: string) {
    // Numa só operação na base de dados (500 por pedido), pela mesma regra do botão.
    return this.k.affiliateMany(await this.k.verify(a), d.items);
  }

  @Post('publish') @HttpCode(HttpStatus.OK) @ApiOperation({ summary: 'Publica/despublica vários produtos de uma vez (rápido)' })
  async publishMany(@Body() d: PublishManyDto, @Headers('authorization') a?: string) {
    return this.k.publishMany(await this.k.verify(a), d.items, d.published);
  }

  @Post('markup') @HttpCode(HttpStatus.OK) @ApiOperation({ summary: 'Define a margem (o preço de venda) em vários produtos de uma vez' })
  async markupMany(@Body() d: MarkupManyDto, @Headers('authorization') a?: string) {
    return this.k.markupMany(await this.k.verify(a), d.items, d.markupPct);
  }

  /** O associado deixa de vender o produto (a publicação sai do marketplace). As comissões já ganhas mantêm-se. */
  @Delete(':company/:product') @ApiOperation({ summary: 'Remove a afiliação a um produto' })
  async remove(@Param('company') company: string, @Param('product') product: string, @Headers('authorization') a?: string) {
    const me = await this.k.verify(a);
    const c = await this.prisma.company.findUnique({ where: { code: company } });
    if (!c) throw new NotFoundException('Empresa indisponível.');
    const n = await this.prisma.$executeRaw(Prisma.sql`
      DELETE FROM ${T('kwanza_affiliations')} WHERE "associateId" = ${me.id}::uuid AND "companyId" = ${c.id}::uuid AND "productCode" = ${product}`);
    if (!n) throw new NotFoundException('Não está afiliado a este produto.');
    return { ok: true as const };
  }
}
