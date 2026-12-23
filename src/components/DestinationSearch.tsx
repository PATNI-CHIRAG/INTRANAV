import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { MapPin, Search, X } from 'lucide-react';
import type { Building, RoomPOI } from '../types/navigation';
import { getFloorById } from '../engine/coordinates';

interface DestinationSearchProps {
  building: Building;
  floorFilterId: string | 'all';
  selectedDestination: RoomPOI | null;
  onSelectDestination: (room: RoomPOI) => void;
  onClearDestination: () => void;
  placeholder?: string;
  excludeRoomId?: string;
}

export const DestinationSearch: React.FC<DestinationSearchProps> = ({
  building,
  floorFilterId,
  selectedDestination,
  onSelectDestination,
  onClearDestination,
  placeholder = 'Choose destination (e.g. Room 202)',
  excludeRoomId,
}) => {
  const inputId = useId();
  const listboxId = useId();
  const [query, setQuery] = useState(selectedDestination ? selectedDestination.name : '');
  const [isOpen, setIsOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const wrapperRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setQuery(selectedDestination ? selectedDestination.name : '');
  }, [selectedDestination]);

  const filteredRooms = useMemo(() => {
    const q = query.trim().toLowerCase();
    const effectiveQuery =
      selectedDestination && q === selectedDestination.name.toLowerCase() ? '' : q;

    return building.rooms.filter((room) => {
      if (excludeRoomId && room.id === excludeRoomId) return false;
      if (floorFilterId !== 'all' && room.floorId !== floorFilterId) return false;
      if (!effectiveQuery) return true;
      const floorName = getFloorById(building.floors, room.floorId)?.name.toLowerCase() ?? '';
      return (
        room.name.toLowerCase().includes(effectiveQuery) ||
        room.code.toLowerCase().includes(effectiveQuery) ||
        (room.subtitle?.toLowerCase().includes(effectiveQuery) ?? false) ||
        floorName.includes(effectiveQuery) ||
        room.searchableKeywords.some((k) => k.includes(effectiveQuery))
      );
    });
  }, [building.rooms, building.floors, floorFilterId, query, selectedDestination, excludeRoomId]);

  const handleChoose = (room: RoomPOI) => {
    onSelectDestination(room);
    setQuery(room.name);
    setIsOpen(false);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setIsOpen(true);
      setActiveIndex((prev) => (filteredRooms.length > 0 ? (prev + 1) % filteredRooms.length : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setIsOpen(true);
      setActiveIndex((prev) =>
        filteredRooms.length > 0 ? (prev - 1 + filteredRooms.length) % filteredRooms.length : 0
      );
    } else if (e.key === 'Enter' && isOpen && filteredRooms[activeIndex]) {
      e.preventDefault();
      handleChoose(filteredRooms[activeIndex]);
    } else if (e.key === 'Escape') {
      setIsOpen(false);
    }
  };

  return (
    <div
      className="compact-search-wrap"
      ref={wrapperRef}
      onBlur={(e) => {
        if (!wrapperRef.current?.contains(e.relatedTarget as Node)) {
          setIsOpen(false);
        }
      }}
    >
      <div className="combobox-wrapper">
        <Search size={15} className="combobox-icon" aria-hidden="true" />
        <input
          id={inputId}
          type="text"
          role="combobox"
          aria-label="Destination location"
          aria-expanded={isOpen}
          aria-controls={listboxId}
          aria-autocomplete="list"
          aria-activedescendant={
            isOpen && filteredRooms[activeIndex] ? `${listboxId}-${filteredRooms[activeIndex].id}` : undefined
          }
          className="combobox-input"
          placeholder={placeholder}
          value={query}
          onFocus={() => {
            setIsOpen(true);
            setActiveIndex(0);
          }}
          onChange={(e) => {
            setQuery(e.target.value);
            setIsOpen(true);
            setActiveIndex(0);
          }}
          onKeyDown={handleKeyDown}
        />
        {(query || selectedDestination) && (
          <button
            type="button"
            className="combobox-clear-btn"
            aria-label="Clear destination"
            onClick={() => {
              setQuery('');
              onClearDestination();
              setIsOpen(true);
            }}
          >
            <X size={14} aria-hidden="true" />
          </button>
        )}
      </div>

      {isOpen && (
        <ul id={listboxId} role="listbox" className="combobox-listbox" aria-label="Destinations">
          {filteredRooms.length === 0 ? (
            <li className="combobox-empty" role="option" aria-selected={false}>
              <strong>No matching location on this floor</strong>
              <span>Try &ldquo;202&rdquo;, &ldquo;Lab&rdquo;, or switch the destination floor.</span>
            </li>
          ) : (
            filteredRooms.map((room, idx) => {
              const fl = getFloorById(building.floors, room.floorId);
              const isSelected = selectedDestination?.id === room.id;
              const isActive = idx === activeIndex;
              return (
                <li
                  key={room.id}
                  id={`${listboxId}-${room.id}`}
                  role="option"
                  aria-selected={isSelected}
                  className={`combobox-option ${isActive ? 'is-focused' : ''} ${isSelected ? 'is-selected' : ''}`}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    handleChoose(room);
                  }}
                >
                  <span className="option-code">{room.code}</span>
                  <span className="option-text">
                    <strong>{room.name}</strong>
                    <small>
                      {fl?.name} ({fl?.elevationMeters} m)
                    </small>
                  </span>
                  <span className="option-pin" aria-hidden="true">
                    <MapPin size={13} />
                  </span>
                </li>
              );
            })
          )}
        </ul>
      )}
    </div>
  );
};
