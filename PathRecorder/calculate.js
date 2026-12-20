// 计算两点之间的距离
function distance(a, b) {
    return Math.sqrt(Math.pow(a.x - b.x, 2) + Math.pow(a.y - b.y, 2));
}

// 计算点到线段的距离
function pointLineDistance(point, start, end) {
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const lengthSquared = dx * dx + dy * dy;
    if (!lengthSquared) return distance(point, start);
    const projection = ((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared;
    const t = Math.max(0, Math.min(1, projection));
    return Math.hypot(point.x - start.x - t * dx, point.y - start.y - t * dy);
}

// 在折返点和动作边界分段，避免共线往返被合并。迭代简化避免长路线递归溢出。
function rdp(points, epsilon) {
    if (points.length <= 2) return points;
    const keep = new Set([0, points.length - 1]);
    const ranges = [];
    let first = 0;
    for (let i = 1; i < points.length - 1; i++) {
        const a = points[i - 1], b = points[i], c = points[i + 1];
        const turn = (b.x - a.x) * (c.x - b.x) + (b.y - a.y) * (c.y - b.y);
        if (turn < 0 || b.action || b.optimize === false || b.type === "target" ||
            b.type === "teleport" || b.state !== a.state || b.state !== c.state) {
            keep.add(i);
            ranges.push([first, i]);
            first = i;
        }
    }
    ranges.push([first, points.length - 1]);
    while (ranges.length) {
        const [start, end] = ranges.pop();
        let max = 0, split = -1;
        for (let i = start + 1; i < end; i++) {
            const error = pointLineDistance(points[i], points[start], points[end]);
            if (error > max) { split = i; max = error; }
        }
        if (split >= 0 && max >= epsilon) {
            keep.add(split);
            ranges.push([start, split], [split, end]);
        }
    }
    return points.filter((_, i) => keep.has(i));
}
export { distance, rdp };
