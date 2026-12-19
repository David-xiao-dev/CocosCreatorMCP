import { _decorator, Component, Label, Node, ResolutionPolicy, screen, view, Vec3, sys } from 'cc';
const { ccclass, property } = _decorator;

@ccclass('InventoryActions')
export class InventoryActions extends Component {
    static readonly mcpFields = ['coins','potions','saved','transactions','slot','loaded','open','toggles','ready','cleared'];
    coins = 250;
    potions = 0;
    transactions = 0;
    toggles = 0;
    slot = '';
    loaded = false;
    saved = false;
    ready = false;
    open = true;
    cleared = false;
    private fault = '';
    private pending = false;

    @property(Label)
    caption: Label | null = null;

    private original = new Map<string, {position: Vec3, scale: Vec3}>();
    private last = '';
    private portrait = false;

    start() {
        for (const child of this.node.children) {
            this.original.set(child.name, {position: child.position.clone(), scale: child.scale.clone()});
        }
        screen.on('window-resize', this.scheduleFit, this);
        this.scheduleFit();
        if (typeof location !== 'undefined') this.setupTest(new URLSearchParams(location.search));
    }

    private get key() { return 'cocos-mcp.inventory.test.v1.' + this.slot; }
    private setupTest(args: URLSearchParams) {
        const id = args.get('testSlot') || '';
        if (!/^[a-f0-9-]{36}$/.test(id)) return;
        this.slot = id;
        if (args.get('clearSlot') === '1') {
            sys.localStorage.removeItem(this.key);
            this.cleared = sys.localStorage.getItem(this.key) == null;
            return;
        }
        this.fault = args.get('fault') || '';
        const raw = sys.localStorage.getItem(this.key);
        if (raw) {
            const state = JSON.parse(raw);
            this.coins = state.coins;
            this.potions = state.potions;
            this.loaded = this.saved = true;
        }
        this.text('Details/Name','Tide Potion');
        this.text('Details/Type','RARE     /     POTION');
        this.refresh();
        this.node.getChildByName('Purse')!.on(Node.EventType.TOUCH_END, this.toggle, this);
        this.ready = true;
    }

    private text(path: string, text: string) {
        this.node.getChildByPath(path)!.getComponent(Label)!.string = text;
    }

    private refresh() {
        this.text('Coins',String(this.coins));
        this.text('Items/View/Content/Item01','01     Tide Potion   x' + this.potions);
        this.text('Buy/Text',this.coins < 100 ? 'Not enough coins' : 'Buy    /    100 coins');
    }

    private toggle() {
        this.open = !this.open;
        for (const name of ['Items','Ledger','Category','Capacity','ScrollHint','Details','Buy']) {
            this.node.getChildByName(name)!.active = this.open;
        }
        this.toggles++;
    }

    onDestroy() {
        this.node.getChildByName('Purse')?.off(Node.EventType.TOUCH_END, this.toggle, this);
        screen.off('window-resize', this.scheduleFit, this);
    }

    private scheduleFit() {
        this.scheduleOnce(this.fit, 0);
    }

    // Only reposition existing, editable nodes. Keep the authored landscape positions.
    private fit() {
        const {width, height} = screen.windowSize;
        if (!width || !height || this.last === width + '/' + height) return;
        this.last = width + '/' + height;
        if (width >= height) {
            if (this.portrait) {
                view.setDesignResolutionSize(1280, 720, ResolutionPolicy.SHOW_ALL);
                for (const child of this.node.children) {
                    const saved = this.original.get(child.name);
                    if (saved) {
                        child.setPosition(saved.position);
                        child.setScale(saved.scale);
                    }
                }
                this.portrait = false;
            }
            return;
        }
        this.portrait = true;
        const h = Math.round(640 * height / width);
        view.setDesignResolutionSize(640, h, ResolutionPolicy.SHOW_ALL);
        const scale = Math.min(1.04, (h - 144) / 1040);
        const upper = (h / 2 - 110) / 2 + 50 + (h - 1120) * 0.10;
        const center = -46;
        const offset = Math.min(upper, (h - 144) / 4);
        const place = (name: string, x: number, y: number, s: number) => {
            const n = this.node.getChildByName(name);
            if (n) {
                n.setPosition(x, y, 0);
                n.setScale(s, s, 1);
            }
        };
        place('Night', 0, 0, h / 440);
        place('Title', -128, h / 2 - 58, 1.08);
        place('Purse', 188, h / 2 - 58, 1.1);
        place('Coins', 216, h / 2 - 58, 1.1);
        place('Details', 0, center + offset, scale);
        place('Buy', 0, center + offset - 192 * scale, scale);
        const listY = center - offset;
        place('Ledger', 0, listY, scale);
        place('Category', -147 * scale, listY + 218 * scale, scale);
        place('Capacity', 168 * scale, listY + 218 * scale, scale);
        place('Items', -3 * scale, listY - 15 * scale, scale);
        place('ScrollHint', -8 * scale, listY - 227 * scale, scale);
    }

    onBuy() {
        if (this.slot) {
            if (!this.ready || this.pending || this.coins < 100 || this.fault === 'disabled') return;
            if (this.fault === 'exception') throw new Error('InventoryActions sample purchase failure');
            if (this.fault === 'display') { this.text('Coins','150'); return; }
            this.pending = true;
            this.saved = false;
            this.coins -= 100;
            this.potions++;
            this.transactions++;
            this.refresh();
            this.scheduleOnce(() => {
                if (this.fault !== 'storage') {
                    const raw = JSON.stringify({coins:this.coins,potions:this.potions});
                    sys.localStorage.setItem(this.key, raw);
                    this.saved = sys.localStorage.getItem(this.key) === raw;
                }
                this.pending = false;
            }, 0.35);
            return;
        }
        if (this.caption) this.caption.string = 'Selected';
    }
}
