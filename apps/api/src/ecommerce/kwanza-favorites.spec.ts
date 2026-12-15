import { cleanFavorites } from './kwanza.service';

describe('favoritos do associado', () => {
  it('aceita códigos de produto e de publicação, sem repetidos', () => {
    expect(cleanFavorites(['loja-a::P1', 'loja-a::P1', 'loja-b::X-2::AB12CD', ' loja-c::Y '])).toEqual(['loja-a::P1', 'loja-b::X-2::AB12CD', 'loja-c::Y']);
  });
  it('recusa lixo e limita a 200', () => {
    expect(cleanFavorites(['<script>', 'a::b::c::d', '::x', 'a::'])).toEqual([]);
    expect(cleanFavorites(Array.from({ length: 300 }, (_, i) => `l::p${i}`))).toHaveLength(200);
  });
});
