import { _decorator, Component, Label, ResolutionPolicy, screen, view, Vec3 } from 'cc';
const { ccclass, property } = _decorator;

@ccclass('InventoryActions')
export class InventoryActions extends Component {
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
    }

    onDestroy() {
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
        if (this.caption) this.caption.string = 'Selected';
    }
}
