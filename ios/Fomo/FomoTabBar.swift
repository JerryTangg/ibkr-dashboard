import SwiftUI
import UIKit

extension Color {
    static let fomoIndigo = Color(red: 76.0 / 255, green: 98.0 / 255, blue: 229.0 / 255)
}

struct FomoTabBar: View {
    let selection: FomoTab
    let onSelect: @MainActor (FomoTab) -> Void

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.colorSchemeContrast) private var contrast
    @ScaledMetric(relativeTo: .body) private var iconSize: CGFloat = 21
    @Namespace private var lens

    private var selectedInk: Color {
        switch (colorScheme, contrast) {
        case (.dark, .increased): return Color(red: 0.79, green: 0.87, blue: 1)
        case (.dark, _): return Color(red: 0.54, green: 0.70, blue: 1)
        case (_, .increased): return Color(red: 0.06, green: 0.16, blue: 0.60)
        default: return Color(red: 0.12, green: 0.24, blue: 0.87)
        }
    }

    var body: some View {
        Group {
            if #available(iOS 26.0, *), !reduceTransparency {
                glassBar
            } else {
                materialBar
            }
        }
        .padding(.horizontal, 11)
        .padding(.vertical, 6)
        .animation(reduceMotion ? nil : .spring(response: 0.32, dampingFraction: 0.82), value: selection)
        .sensoryFeedback(.selection, trigger: selection)
        .accessibilityElement(children: .contain)
        .accessibilityLabel("主导航")
    }

    @available(iOS 26.0, *)
    private var glassBar: some View {
        GlassEffectContainer(spacing: 4) {
            tabs {
                Capsule()
                    .fill(.clear)
                    .glassEffect(.regular.tint(Color.fomoIndigo.opacity(0.10)).interactive(), in: Capsule())
            }
        }
        .glassEffect(.regular, in: Capsule())
    }

    private var materialBar: some View {
        tabs {
            Capsule().fill(Color.fomoIndigo.opacity(0.10))
        }
        .background {
            if reduceTransparency {
                Capsule().fill(Color(uiColor: .secondarySystemBackground))
            } else {
                Capsule().fill(.regularMaterial)
            }
        }
        .overlay { Capsule().strokeBorder(.primary.opacity(0.12)).allowsHitTesting(false) }
    }

    private func tabs<Highlight: View>(@ViewBuilder highlight: @escaping () -> Highlight) -> some View {
        HStack(spacing: 0) {
            ForEach(FomoTab.allCases) { tab in
                let selected = selection == tab
                Button {
                    onSelect(tab)
                } label: {
                    VStack(spacing: 3) {
                        Image(systemName: tab.symbol)
                            .font(.system(size: iconSize, weight: selected ? .bold : .medium))
                            .accessibilityHidden(true)
                        Text(tab.title)
                            .font(.caption.weight(selected ? .bold : .medium))
                            .lineLimit(1)
                            .minimumScaleFactor(0.65)
                    }
                    .foregroundStyle(selected ? selectedInk : Color.primary)
                    .padding(.vertical, 6)
                    .frame(maxWidth: .infinity, minHeight: 54)
                    .background {
                        if selected {
                            highlight()
                                .matchedGeometryEffect(id: "selection", in: lens)
                                .transition(.identity)
                                .allowsHitTesting(false)
                        }
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(Text(tab.title))
                .accessibilityAddTraits(selected ? .isSelected : [])
            }
        }
        .padding(4)
    }
}
