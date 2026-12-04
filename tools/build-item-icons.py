# Genera data/item_icons.json: qué imagen del paquete de recursos de Minecraft
# Bedrock corresponde a cada objeto (solo las rutas, no las imágenes).
#   i = icono de objeto, x = planta/antorcha (imagen plana), b = bloque (arriba, lado, frente)
# Uso: desde una carpeta con item_texture.json, terrain_texture.json y blocks.json
# del paquete oficial (github.com/Mojang/bedrock-samples, resource_pack/):
#   python3 tools/build-item-icons.py  → escribe icons.json; cópialo a data/item_icons.json
import os
import json,re,sys
def load(f):
    t=open(f).read(); t=re.sub(r'^\s*//.*$','',t,flags=re.M); return json.loads(t)
it=load('item_texture.json')['texture_data']; tt=load('terrain_texture.json')['texture_data']; bl=load('blocks.json')
names=json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'data', 'names_es.json')))['items']
def paths(v):
    t=v['textures']
    if isinstance(t,str): return [t]
    if isinstance(t,dict): return [t.get('path')]
    out=[]
    for x in t: out.append(x if isinstance(x,str) else x.get('path'))
    return out
P=set()
for v in it.values(): P.update(p for p in paths(v) if p)
def tpath(key):  # terrain key -> path
    v=tt.get(key)
    if not v: return None
    ps=paths(v); return ps[0] if ps else None
MANUAL={'axolotl_bucket':'bucket_axolotl','baked_potato':'potato_baked','beef':'beef_raw','beetroot_seeds':'seeds_beetroot','bone_meal':'dye_powder_white','book':'book_normal','bow':'bow_standby','bucket':'bucket_empty','chest_minecart':'minecart_chest','chicken':'chicken_raw','clock':'clock_item','cocoa_beans':'dye_powder_brown','cod':'fish_raw','cod_bucket':'bucket_cod','command_block_minecart':'minecart_command_block','compass':'compass_item','cooked_cod':'fish_cooked','cooked_salmon':'fish_salmon_cooked','crossbow':'crossbow_standby','dark_oak_boat':'boat_darkoak','dark_oak_sign':'sign_darkoak','dragon_breath':'dragons_breath','empty_map':'map_empty','enchanted_book':'book_enchanted','enchanted_golden_apple':'apple_golden','fermented_spider_eye':'spider_eye_fermented','filled_map':'map_filled','fire_charge':'fireball','firework_rocket':'fireworks','firework_star':'fireworks_charge','fishing_rod':'fishing_rod_uncast','glass_bottle':'potion_bottle_empty','glistering_melon_slice':'melon_speckled','glow_ink_sac':'dye_powder_glow','golden_apple':'apple_golden','golden_carrot':'carrot_golden','heart_of_the_sea':'heartofthesea_closed','hopper_minecart':'minecart_hopper','ink_sac':'dye_powder_black','iron_chain':'chain','lapis_lazuli':'dye_powder_blue','lava_bucket':'bucket_lava','lingering_potion':'potion_bottle_lingering','lodestone_compass':'lodestonecompass_item','melon_seeds':'seeds_melon','melon_slice':'melon','milk_bucket':'bucket_milk','minecart':'minecart_normal','mutton':'mutton_raw','nautilus_shell':'nautilus','oak_sign':'sign','poisonous_potato':'potato_poisonous','popped_chorus_fruit':'chorus_fruit_popped','porkchop':'porkchop_raw','potion':'potion_bottle_drinkable','powder_snow_bucket':'bucket_powder_snow','pufferfish':'fish_pufferfish_raw','pufferfish_bucket':'bucket_pufferfish','pumpkin_seeds':'seeds_pumpkin','rabbit':'rabbit_raw','recovery_compass':'recovery_compass_item','redstone':'redstone_dust','salmon':'fish_salmon_raw','salmon_bucket':'bucket_salmon','shield':'../entity/shield','slime_ball':'slimeball','splash_potion':'potion_bottle_splash','sugar_cane':'reeds','tnt_minecart':'minecart_tnt','totem_of_undying':'totem','tropical_fish':'fish_clownfish_raw','tropical_fish_bucket':'bucket_tropical','tropical_fish_spawn_egg':'spawn_eggs/spawn_egg_tropicalfish','turtle_scute':'turtle_shell_piece','water_bucket':'bucket_water','wheat_seeds':'seeds_wheat','writable_book':'book_writable','zombie_pigman_spawn_egg':'spawn_eggs/spawn_egg_zombified_piglin','red_shrub':'../blocks/red_shrub','banner':'banner_pattern','golden_spear':'spear/gold_spear','wooden_spear':'spear/wood_spear','golden_nautilus_armor':'nautilus_armor/gold_nautilus_armor'}
res={}; miss=[]
def item_cands(i):
    c=[MANUAL[i]] if i in MANUAL else []
    c+=[i]
    subs=[('wooden_','wood_'),('golden_','gold_'),('_wood_',''),]
    for a,b in subs:
        if a in i: c.append(i.replace(a,b))
    m=re.match(r'cooked_(.+)',i)
    if m: c+= [m.group(1)+'_cooked']
    m=re.match(r'(.+)_spawn_egg',i)
    if m: c+= ['spawn_eggs/spawn_egg_'+m.group(1), 'egg_'+m.group(1)]
    m=re.match(r'(\w+)_boat$',i)
    if m: c+= ['boat_'+m.group(1)]
    m=re.match(r'(\w+)_chest_boat$',i)
    if m: c+= [m.group(1)+'_chest_boat','chest_boat_'+m.group(1)]
    m=re.match(r'(\w+)_door$',i)
    if m: c+= ['door_'+m.group(1)]
    m=re.match(r'(\w+)_bed$',i)
    if m: c+= ['bed_'+m.group(1).replace('light_gray','silver')]
    m=re.match(r'(\w+)_dye$',i)
    if m: c+= ['dye_powder_'+m.group(1).replace('light_gray','silver')]
    m=re.match(r'music_disc_(\w+)',i)
    if m: c+= ['record_'+m.group(1)]
    m=re.match(r'(\w+)_sign$',i)
    if m: c+= ['sign_'+m.group(1)]
    m=re.match(r'(\w+)_harness$',i)
    if m: c+= ['harness/harness_'+m.group(1)]
    m=re.match(r'(\w+)_spear$',i)
    if m: c+= ['spear/'+m.group(1)+'_spear']
    m=re.match(r'(\w+)_nautilus_armor$',i)
    if m: c+= ['nautilus_armor/'+i]
    m=re.match(r'(\w+)_bundle$',i)
    if m: c+= ['bundle_'+m.group(1)]
    import os
    return [os.path.normpath('textures/items/'+x) for x in c]
CROSS=re.compile(r'(sapling|_flower$|^poppy|dandelion|orchid|allium|azure_bluet|tulip|oxeye|cornflower|lily_of|wither_rose|_mushroom$|^fern$|large_fern|short_grass|tall_grass|dead_bush|torch$|^rail|_rail$|vine|lever|_fungus$|_roots$|sweet_berry|kelp|seagrass|sugar_cane|reeds|bamboo$|^ladder|cobweb|web$|lantern$|chain$|pointed_dripstone|amethyst_bud|amethyst_cluster|sea_pickle|propagule|spore_blossom|_sprouts$|pink_petals|wildflowers|bush$|leaf_litter|cactus_flower|eyeblossom|firefly_bush|hanging_moss|glow_lichen|sculk_vein|hanging_roots|big_dripleaf|small_dripleaf)')
for i in sorted(names):
    got=None
    for c in item_cands(i):
        if c in P: got=['i',c]; break
    bi={'grass_block':'grass','sea_lantern':'seaLantern'}.get(i,i)
    if not got and bi in bl:
        t=bl[bi].get('carried_textures') or bl[bi].get('textures')
        if isinstance(t,str): up=side=front=t
        elif isinstance(t,dict):
            up=t.get('up') or t.get('side'); side=t.get('side') or t.get('north') or up; front=t.get('south') or t.get('north') or side
        else: t=None
        if t:
            pu,ps,pf=tpath(up),tpath(side),tpath(front)
            if pu and ps:
                got=['x',ps] if CROSS.search(i) else ['b',pu,ps,pf]
    if not got: miss.append(i)
    else: res[i]=got
# cabezas: la cara del mob (icons.js recorta la cara de la textura de la entidad)
HEADS={'skeleton_skull':'skeleton/skeleton','wither_skeleton_skull':'skeleton/wither_skeleton','zombie_head':'zombie/zombie',
       'creeper_head':'creeper/creeper','player_head':'steve','piglin_head':'piglin/piglin'}
for k,v in HEADS.items(): res[k]=['i','textures/entity/'+v]
res.pop('dragon_head',None)
print(len(res),'mapeados',len(miss),'sin icono',file=sys.stderr)
print(' '.join(miss),file=sys.stderr)
json.dump(res,open('icons.json','w'),separators=(',',':'),ensure_ascii=False)
